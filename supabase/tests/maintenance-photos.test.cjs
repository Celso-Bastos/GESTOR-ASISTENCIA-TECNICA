/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS SQL harness. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');

const migration = name => readFileSync(join(__dirname, '../migrations', name), 'utf8');
const hash = 'a'.repeat(64);

test('0024: fotos privadas, vínculo imutável, histórico e retomada', async t => {
  const db = new PGlite();
  const org = randomUUID(), other = randomUUID(), user = randomUUID(), outsider = randomUUID();
  const order = randomUUID(), foreignOrder = randomUUID(), secondOrder = randomUUID();
  const q = (query, args = []) => db.query(query, args);
  async function as(role, actor = '') {
    await db.exec('reset role');
    await q("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
    if (role) await db.exec('set role ' + role);
  }
  const record = (operation, options = {}) => q(
    'select * from record_maintenance_photo($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [options.org ?? org, options.order ?? order, options.actor ?? user, operation,
      options.position ?? 'front', options.stage ?? 'intake', options.hash ?? hash,
      options.size ?? 123, options.complete ?? false]
  ).then(({ rows }) => rows[0]);
  const recover = ({ tenant = org, id = order, actor = user } = {}) => q(
    'select recover_maintenance_photos($1,$2,$3) as recovered', [tenant,id,actor]
  ).then(({ rows }) => rows[0].recovered);
  const store = (path, metadata = { mimetype: 'image/jpeg', size: 123 }) => q(
    "insert into storage.objects(bucket_id,name,metadata) values ('maintenance-photos',$1,$2)", [path, metadata]
  );
  try {
    await db.exec("\n      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;\n      create schema auth; create table auth.users(id uuid primary key, email text, raw_app_meta_data jsonb);\n      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;\n      create schema storage;\n      create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);\n      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text not null,metadata jsonb,unique(bucket_id,name));\n      alter table storage.objects enable row level security;\n      grant usage on schema public,auth,storage to authenticated,anon,service_role;\n      grant select,insert,update,delete on storage.objects to authenticated,anon;\n      create policy test_broad_storage_access on storage.objects for all to authenticated,anon using (true) with check (true);\n");
    await db.exec(migration('0001_initial_schema.sql').replace('create extension if not exists pgcrypto;', ''));
    for (const name of ['0009_allow_customers_without_phone.sql','0012_account_requests.sql','0013_account_request_password_signup.sql','0018_organization_warranty_document.sql','0024_maintenance_device_photos.sql']) {
      await db.exec(migration(name));
    }
    await q('insert into auth.users(id) values($1),($2)', [user, outsider]);
    await q("insert into organizations(id,name,slug) values($1,'Loja A','loja-a'),($2,'Loja B','loja-b')", [org, other]);
    await q("insert into organization_members(organization_id,user_id,role) values($1,$2,'employee'),($3,$4,'owner')", [org, user, other, outsider]);
    for (const [id, tenant] of [[order,org],[foreignOrder,other],[secondOrder,org]]) {
      const customer = (await q("insert into customers(organization_id,name) values($1,'Sem telefone') returning id",[tenant])).rows[0].id;
      const device = (await q("insert into devices(organization_id,customer_id,model) values($1,$2,'Modelo') returning id",[tenant,customer])).rows[0].id;
      await q("insert into maintenance_orders(id,organization_id,customer_id,device_id,order_number,reported_issue) values($1,$2,$3,$4,$5,'Relato')",[id,tenant,customer,device,id]);
    }
    await db.exec('grant select on maintenance_orders to authenticated;');
    let first;
    const intake = randomUUID();
    await t.test('bucket fechado, sem escrita direta, com reserva reconhecível após falha', async () => {
      assert.deepEqual((await q('select id,public,file_size_limit,allowed_mime_types from storage.buckets order by id')).rows,[
        { id:'maintenance-photos',public:false,file_size_limit:3145728,allowed_mime_types:['image/jpeg'] },
        { id:'organization-documents',public:false,file_size_limit:4194304,allowed_mime_types:['application/pdf'] }
      ]);
      await as('authenticated', user);
      await assert.rejects(record(intake), /permission denied/);
      await assert.rejects(recover(), /permission denied/);
      await assert.rejects(store('qualquer.jpg'), /row-level security/);
      await as('service_role');
      await assert.rejects(record(intake, { stage:'delivery' }), /situação da OS mudou/);
      await assert.rejects(record(intake, { order:foreignOrder }), /negado/);
      await assert.rejects(record(intake, { actor:outsider }), /negado/);
      first = await record(intake);
      assert.equal(first.complete,false);
      assert.match(first.object_path,new RegExp('^'+org+'/'+order+'/[a-f0-9-]+\\.jpg$'));
      assert.ok(!first.object_path.includes(intake));
      assert.deepEqual(await record(intake),first);
      await assert.rejects(record(intake, { complete:true }), /ainda não confirmada/);
      assert.equal(await recover(),0);
      await assert.rejects(record(intake, { hash:'b'.repeat(64) }), /já utilizada/);
      await assert.rejects(record(intake, { order:secondOrder }), /já utilizada/);
      await as(null);
      await store(first.object_path);
      await as('authenticated',user);
      assert.equal((await q('select * from maintenance_photos')).rows.length,0);
      assert.equal((await q("select * from storage.objects where bucket_id='maintenance-photos'")).rows.length,0);
      await as('service_role');
      // Simulate a reload: only the OS and server-authenticated identity are needed.
      await assert.rejects(recover({ actor:outsider }), /negado/);
      await assert.rejects(recover({ id:foreignOrder }), /negado/);
      assert.equal(await recover({ id:secondOrder }),0);
      assert.equal(await recover(),1);
      assert.equal(await recover(),0);
      const result = await record(intake,{complete:true});
      assert.deepEqual(result,{...first,complete:true});
      assert.deepEqual(await record(intake,{complete:true}),result);
      // Simulate a lost finalization response and re-selection after a reload.
      const afterReload = randomUUID();
      assert.deepEqual(await record(afterReload),result);
      assert.deepEqual(await record(afterReload,{complete:true}),result);
      await as('authenticated',user);
      assert.equal((await q('select * from maintenance_photos')).rows.length,1);
      await as('service_role');
    });

    await t.test('entrega e nova foto preservam entrada; nomes ou conteúdo não podem ser trocados', async () => {
      const rear = randomUUID(), delivery = randomUUID();
      const savedRear = await record(rear,{position:'rear'});
      await as(null);
      await store(savedRear.object_path);
      await as('service_role');
      await record(rear,{position:'rear',complete:true});
      await as(null);
      await q("update maintenance_orders set status='entregue',delivered_at=now() where id=$1",[order]);
      await as('service_role');
      assert.equal((await record(intake)).complete,true);
      await assert.rejects(record(randomUUID(), { hash:"c".repeat(64) }),/situação da OS mudou/);
      const savedDelivery = await record(delivery,{stage:'delivery'});
      await as(null);
      await store(savedDelivery.object_path);
      await as('service_role');
      await record(delivery,{stage:'delivery',complete:true});
      await as('authenticated',user);
      const evidence = (await q('select stage,position,recorded_by,recorded_at from maintenance_photos order by stage,position')).rows;
      assert.deepEqual(evidence.map(({ stage,position }) => [stage,position]),[['delivery','front'],['intake','front'],['intake','rear']]);
      assert.ok(evidence.every(row=>row.recorded_at && row.recorded_by===user));
      assert.equal((await q("select name from storage.objects where bucket_id='maintenance-photos'")).rows.length,3);
      await assert.rejects(q('delete from maintenance_photos'),/permission denied/);
      assert.equal((await q('delete from storage.objects where name=$1 returning name',[first.object_path])).rows.length,0);
    });

    await t.test('RLS bloqueia outras organizações, sessão bloqueada e acesso anônimo', async () => {
      await as('authenticated',outsider);
      assert.equal((await q('select * from maintenance_photos')).rows.length,0);
      assert.equal((await q('select * from storage.objects where name=$1',[first.object_path])).rows.length,0);
      await as('anon');
      assert.equal((await q('select * from storage.objects where name=$1',[first.object_path])).rows.length,0);
      await assert.rejects(q('select * from maintenance_photos'),/permission denied/);
      await as(null);
      await q("update auth.users set raw_app_meta_data='{\"account_status\":\"pending\"}' where id=$1",[user]);
      await as('authenticated',user);
      assert.equal((await q('select * from maintenance_photos')).rows.length,0);
      assert.equal((await q('select * from storage.objects where name=$1',[first.object_path])).rows.length,0);
    });
  } finally {
    await db.close();
  }
});
