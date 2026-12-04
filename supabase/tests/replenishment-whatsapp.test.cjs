const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const {randomUUID}=require('node:crypto');const {PGlite}=require('@electric-sql/pglite');
const sql=name=>fs.readFileSync(path.join(__dirname,'../migrations',name),'utf8');
test('0019: fornecedores N:N, preferencial único, RLS, roles e isolamento no PostgreSQL',async t=>{
 const db=new PGlite();const org=randomUUID(),other=randomUUID(),owner=randomUUID(),admin=randomUUID(),employee=randomUUID(),outsider=randomUUID(),nomember=randomUUID();
 const product=randomUUID(),productB=randomUUID(),foreignProduct=randomUUID();let a,b,c,foreign;
 const q=(text,args=[])=>db.query(text,args);
 async function login(user=owner,role='authenticated'){await db.exec('reset role');await q("select set_config('request.jwt.claim.sub',$1,false)",[user??'']);await db.exec(`set role ${role}`);}
 const add=async(name,active=true,organization=org)=> (await q('insert into inventory_suppliers(organization_id,name,is_active) values($1,$2,$3) returning id',[organization,name,active])).rows[0].id;
 const set=(p,s,preferred=false,linked=true,organization=org,operation)=>q('select set_inventory_product_supplier($1,$2,$3,$4)',[organization,p,s,operation??(!linked?'remove':preferred?'prefer':'add')]);
 try{
  await db.exec(`create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
   create schema storage;create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
   create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text not null,metadata jsonb,unique(bucket_id,name));alter table storage.objects enable row level security;
   grant usage on schema storage to authenticated,anon;grant select,insert,update,delete on storage.objects to authenticated,anon;`);
  await db.exec(sql('0001_initial_schema.sql').replace('create extension if not exists pgcrypto;',''));
  for(const name of ['0006_add_product_outflows.sql','0007_add_privacy_screen_protector_category.sql','0008_sync_product_category_constraints.sql','0017_complete_inventory.sql','0018_organization_warranty_document.sql'])await db.exec(sql(name));
  await q('insert into auth.users values($1),($2),($3),($4),($5)',[owner,admin,employee,outsider,nomember]);
  await q("insert into organizations(id,name,slug) values($1,'A','a'),($2,'B','b')",[org,other]);
  await q("insert into organization_members(organization_id,user_id,role) values($1,$2,'owner'),($1,$3,'admin'),($1,$4,'employee'),($5,$6,'owner')",[org,owner,admin,employee,other,outsider]);
  await q("insert into product_model_templates(id,organization_id,category,model_name) values($1,$2,'case','A05'),($3,$2,'cable','USB'),($4,$5,'case','B')",[product,org,productB,foreignProduct,other]);
  await db.exec('grant select,insert,update,delete on organizations,organization_members,product_model_templates to authenticated;');
  const before=(await q('select stock_quantity,minimum_stock from product_model_templates where id=$1',[product])).rows[0];
  await db.exec(sql('0019_inventory_suppliers.sql'));
  await t.test('não introduz coluna global nem altera saldo; tabelas têm RLS e índice preferencial',async()=>{
   assert.equal((await q("select count(*) from information_schema.columns where table_name='organizations' and column_name='replenishment_whatsapp_phone'")).rows[0].count,0);
   assert.deepEqual((await q('select stock_quantity,minimum_stock from product_model_templates where id=$1',[product])).rows[0],before);
   assert.equal((await q("select count(*) from pg_class where relname in ('inventory_suppliers','inventory_product_suppliers') and relrowsecurity")).rows[0].count,2);
   assert.match((await q("select indexdef from pg_indexes where indexname='inventory_product_suppliers_one_preferred_idx'")).rows[0].indexdef,/UNIQUE.*WHERE is_preferred/);
  });
  await login();a=await add('Distribuidora A');b=await add('Atacado B');c=await add('Inativo',false);
  await t.test('nome/telefone/notas válidos; criado por sessão; delete físico proibido',async()=>{
   assert.equal((await q('select created_by from inventory_suppliers where id=$1',[a])).rows[0].created_by,owner);
   for(const name of ['',' '.repeat(2),'x'.repeat(121)])await assert.rejects(add(name),/check constraint/);
   for(const phone of ['123','98999999999','000000000000'])await assert.rejects(q('update inventory_suppliers set whatsapp_phone=$1 where id=$2',[phone,a]),/check constraint/);
   await q("update inventory_suppliers set whatsapp_phone='5598999999999',notes='Contato' where id=$1",[a]);
   await assert.rejects(q('delete from inventory_suppliers where id=$1',[a]),/permission denied/);
   await assert.rejects(q('update inventory_suppliers set organization_id=$1 where id=$2',[other,a]),/permission denied/);
  });
  await t.test('produto com vários fornecedores e fornecedor com vários produtos; sem duplicar vínculo',async()=>{
   await set(product,a);await set(product,b);await set(productB,a);await set(product,a);
   assert.equal((await q('select count(*) from inventory_product_suppliers')).rows[0].count,3);
   await assert.rejects(q('insert into inventory_product_suppliers(organization_id,product_model_id,supplier_id) values($1,$2,$3)',[org,product,a]),/unique constraint/);
  });
  await t.test('preferencial opcional, único e troca atômica; DML direto não consegue dois',async()=>{
   assert.equal((await q('select count(*) from inventory_product_suppliers where is_preferred')).rows[0].count,0);
   await set(product,a,true);await set(product,a);assert.equal((await q('select is_preferred from inventory_product_suppliers where product_model_id=$1 and supplier_id=$2',[product,a])).rows[0].is_preferred,true);await assert.rejects(q('update inventory_product_suppliers set is_preferred=true where supplier_id=$1 and product_model_id=$2',[b,product]),/unique constraint/);
   await set(product,b,true);assert.deepEqual((await q('select supplier_id from inventory_product_suppliers where product_model_id=$1 and is_preferred',[product])).rows,[{supplier_id:b}]);
   await set(product,b,false,true,org,'unprefer');assert.equal((await q('select count(*) from inventory_product_suppliers where is_preferred')).rows[0].count,0);
   await Promise.all([set(product,a,true),set(product,b,true)]);assert.equal((await q('select count(*) from inventory_product_suppliers where product_model_id=$1 and is_preferred',[product])).rows[0].count,1);
  });
  await t.test('inativo preserva vínculos; não pode receber novos; reativação/remover vínculo preserva fornecedor',async()=>{
   await q('update inventory_suppliers set is_active=false where id=$1',[a]);assert.equal((await q('select count(*) from inventory_product_suppliers where supplier_id=$1',[a])).rows[0].count,2);
   await assert.rejects(set(product,a),/indisponível/);await assert.rejects(set(product,c),/indisponível/);
   await assert.rejects(q('insert into inventory_product_suppliers(organization_id,product_model_id,supplier_id) values($1,$2,$3)',[org,product,c]),/row-level security/);
   await set(product,a,false,false);assert.equal((await q('select count(*) from inventory_suppliers where id=$1',[a])).rows[0].count,1);
   await q('update inventory_suppliers set is_active=true where id=$1',[a]);await set(product,a);
  });
  await t.test('custo de compra opcional separado e validado; nenhum total financeiro',async()=>{
   await q('update inventory_product_suppliers set supplier_unit_cost=4.50 where supplier_id=$1',[a]);
   await assert.rejects(q('update inventory_product_suppliers set supplier_unit_cost=-1 where supplier_id=$1',[a]),/check constraint/);
   assert.equal((await q('select default_price from product_model_templates where id=$1',[product])).rows[0].default_price,null);
  });
  await t.test('employee lê mas não cadastra/edita/desativa/vincula/remove/pretere',async()=>{
   await login(employee);assert.equal((await q('select count(*) from inventory_suppliers')).rows[0].count,3);
   await assert.rejects(add('forged'),/row-level security/);
   assert.equal((await q("update inventory_suppliers set name='forged' where id=$1 returning id",[a])).rows.length,0);
   await assert.rejects(set(product,b,true),/não autorizada/);
   assert.equal((await q('delete from inventory_product_suppliers returning id')).rows.length,0);
   assert.equal((await q('update inventory_product_suppliers set is_preferred=true returning id')).rows.length,0);
   await assert.rejects(q('insert into inventory_product_suppliers(organization_id,product_model_id,supplier_id) values($1,$2,$3)',[org,product,c]),/row-level security/);
  });
  await t.test('admin pode editar e preferir; organização B não lê nem escreve A',async()=>{
   await login(admin);await q("update inventory_suppliers set name='A editado' where id=$1",[a]);await set(product,a,true);
   await login(outsider);foreign=await add('Fornecedor B',true,other);
   assert.equal((await q('select id from inventory_suppliers where id=$1',[a])).rows.length,0);assert.equal((await q('select id from inventory_product_suppliers')).rows.length,0);
   assert.equal((await q('update inventory_suppliers set is_active=false where id=$1 returning id',[a])).rows.length,0);
   await assert.rejects(set(product,a,true,true,org),/não autorizada/);
   await assert.rejects(set(product,foreign,true,true,other),/Produto não encontrado/);
   await assert.rejects(q('insert into inventory_product_suppliers(organization_id,product_model_id,supplier_id) values($1,$2,$3)',[other,foreignProduct,a]),/row-level security|foreign key/);
  });
  await t.test('FKs compostas bloqueiam cross-tenant até para papel privilegiado, rollback mantém preferencial',async()=>{
   await db.exec('reset role');
   for(const [organization,p,s]of [[org,product,foreign],[org,foreignProduct,a],[other,product,foreign]])await assert.rejects(q('insert into inventory_product_suppliers(organization_id,product_model_id,supplier_id) values($1,$2,$3)',[organization,p,s]),/foreign key/);
   await login();await assert.rejects(set(product,foreign,true),/indisponível/);
   assert.deepEqual((await q('select supplier_id from inventory_product_suppliers where product_model_id=$1 and is_preferred',[product])).rows,[{supplier_id:a}]);
  });
  await t.test('anônimo/sem membership não acessam tabelas nem RPC',async()=>{
   for(const [user,role]of [[nomember,'authenticated'],[null,'anon']]){
    await login(user,role);await assert.rejects(set(product,a),/não autorizada|permission denied/);
    if(role==='anon')await assert.rejects(q('select * from inventory_suppliers'),/permission denied/);else assert.equal((await q('select * from inventory_suppliers')).rows.length,0);
   }
  });

  await t.test('0022 e 0023 validam recebimento parcial, atomicidade, idempotência e escopo', async () => {
   await db.exec("reset role; create role service_role nologin; alter table auth.users add column email text, add column raw_app_meta_data jsonb");
   for(const name of ['0012_account_requests.sql','0013_account_request_password_signup.sql','0021_add_product_replenishment_extra.sql','0022_receive_inventory_replenishment.sql']) await db.exec(sql(name));
   const newProduct = async (name, category='case') => (await q(
     'insert into product_model_templates(organization_id,category,model_name,minimum_stock) values($1,$2,$3,1) returning id',
     [org,category,name])).rows[0].id;
   const first=await newProduct('Filtro A');
   const second=await newProduct('Filtro B');
   const lone=await newProduct('Sem fornecedor','cable');
   await login();
   await set(first,a); await set(first,b); await set(second,b);
   const snapshot=async(id,quantity) => (await q(
     'select id, stock_quantity as stock, minimum_stock as minimum, replenishment_extra as extra, category, updated_at::text, $2::integer as quantity from product_model_templates where id=$1',
     [id,quantity])).rows[0];
   const receive=(key,items,{category=null,supplier=null,without=false,search='',organization=org}={}) =>
     q('select receive_inventory_replenishment($1,$2,$3,$4,$5,$6,$7) as result',
       [organization,key,category,supplier,without,search,JSON.stringify(items)]);
   const readReceipt=(key,items,{organization=org,category=null,supplier=null,without=false,search=''}={}) =>
     q('select get_inventory_replenishment_receipt($1,$2,$3,$4,$5,$6,$7) as result',
       [organization,key,category,supplier,without,search,JSON.stringify(items)]);
   const balance=async id => (await q('select stock_quantity from product_model_templates where id=$1',[id])).rows[0].stock_quantity;
   await login(employee);
   const items=await Promise.all([snapshot(first,1),snapshot(second,3)]);
   const changed=items.slice().sort((x,y)=>x.id.localeCompare(y.id)); changed[1]={...changed[1],stock:9};
   await assert.rejects(receive(randomUUID(),changed),/escopo mudou/);
   assert.deepEqual(await Promise.all([balance(first),balance(second)]),[0,0]);
   await assert.rejects(receive(randomUUID(),items,{supplier:a}),/fornecedores mudou/);
   await assert.rejects(receive(randomUUID(),items,{category:'cable'}),/escopo mudou/);
   await assert.rejects(receive(randomUUID(),items,{without:true}),/fornecedores mudou/);
   await assert.rejects(receive(randomUUID(),items,{search:'Sem fornecedor'}),/fornecedores mudou/);
   await assert.rejects(receive(randomUUID(),[{...items[0],id:foreignProduct}]),/escopo mudou/);
   const key=randomUUID();
   const scope={category:'case',supplier:a,search:'fíltro a'};
   const result=await receive(key,[items[0]],scope);
   assert.deepEqual(result.rows[0].result,{products:1,units:1});
   assert.deepEqual((await receive(key,[items[0]],scope)).rows,result.rows);
   await assert.rejects(receive(key,[{...items[0],quantity:2}],scope),/já utilizado/);
   await assert.rejects(receive(randomUUID(),[items[0]],{supplier:b}),/escopo mudou/);
   assert.equal(await balance(first),1);
   assert.equal(await balance(second),0);
   const ledger=await q('select quantity,quantity_before,quantity_after,created_by,notes from inventory_movements where product_model_template_id=$1',[first]);
   assert.deepEqual(ledger.rows,[{quantity:1,quantity_before:0,quantity_after:1,created_by:employee,notes:'Lote: '+key}]);
   await receive(randomUUID(),[await snapshot(lone,2)],{without:true});
   assert.equal(await balance(lone),2);

   await db.exec('begin');
   try {
    await receive(randomUUID(),[await snapshot(second,1)],{supplier:b});
    const held = await q("select locktype, mode, ((classid::bigint << 32) | objid::bigint)::text as lock_key from pg_locks where locktype='advisory' or relation in ('inventory_suppliers'::regclass,'inventory_product_suppliers'::regclass)");
    const tenantKey = (await q('select hashtextextended($1::text,22002)::text as key', [org])).rows[0].key;
    assert.ok(held.rows.some(x=>x.locktype==='advisory'&&x.mode==='ShareLock'&&x.lock_key===tenantKey));
    assert.ok(!held.rows.some(x=>x.locktype==='relation'&&x.mode==='ShareLock'));
   } finally { await db.exec('rollback'); }
   await assert.rejects(receive(randomUUID(),items,{organization:other}),/não autorizado/);
   // An oversized receipt created under 0022 must still replay after 0023.
   const legacyKey = randomUUID();
   const legacy = { ...await snapshot(second, 3), quantity: '3' };
   await receive(legacyKey, [legacy], {supplier:b});
   await db.exec('reset role');
   await db.exec(sql('0023_limit_replenishment_receipt_to_suggestion.sql'));
   const partial = await newProduct('Parcial');
   const absent = await newProduct('Ausente');
   const full = await newProduct('Integral');
   await q('update product_model_templates set minimum_stock=5,replenishment_extra=3 where id=$1',[partial]);
   await login(employee);
   assert.deepEqual((await receive(legacyKey, [legacy], {supplier:b})).rows[0].result,{products:1,units:3});
   await assert.rejects(receive(legacyKey, [{...legacy,quantity:3}], {supplier:b}), /já utilizado/);
   assert.equal(await balance(second),3);
   const partialItem = await snapshot(partial, 5);
   const fullItem = await snapshot(full, 1);
   const absentItem = await snapshot(absent, 0);
   assert.equal(await balance(partial),0);
   for (const quantity of [0, -1, 1.5, '1', 2147483648, 9]) {
     await assert.rejects(receive(randomUUID(), [fullItem,{...partialItem,quantity}]));
     assert.equal(await balance(full),0);
     assert.equal(await balance(partial),0);
   }
   // Force a failure on the later locked item after the earlier insert has run.
   const sorted = [fullItem, partialItem].sort((x,y)=>x.id.localeCompare(y.id));
   await db.exec('reset role');
   await db.exec(`create function test_fail_receipt() returns trigger language plpgsql as $$
     begin
       if new.product_model_template_id = '${sorted[1].id}'::uuid then
         raise exception 'falha intermediária de teste';
       end if;
       return new;
     end;
   $$;
   create trigger test_fail_receipt before insert on inventory_movements for each row execute function test_fail_receipt()`);
   await login(employee);
   await assert.rejects(receive(randomUUID(), sorted), /falha intermediária de teste/);
   assert.deepEqual(await Promise.all([balance(full),balance(partial)]),[0,0]);
   assert.equal((await q('select count(*)::int as count from inventory_movements where product_model_template_id in ($1,$2)',[full,partial])).rows[0].count,0);
   await db.exec('reset role; drop trigger test_fail_receipt on inventory_movements; drop function test_fail_receipt()');
   await login(employee);
   const partialKey = randomUUID();
   assert.equal((await readReceipt(partialKey, sorted)).rows[0].result,null);
   assert.deepEqual(await Promise.all([balance(full),balance(partial)]),[0,0]);

   assert.deepEqual((await receive(partialKey, sorted)).rows[0].result,{products:2,units:6});
   assert.deepEqual((await receive(partialKey, sorted)).rows[0].result,{products:2,units:6});
   assert.deepEqual((await readReceipt(partialKey, sorted)).rows[0].result,{products:2,units:6});
   assert.equal((await readReceipt(partialKey, sorted,{search:'outro'})).rows[0].result,null);
   await assert.rejects(readReceipt(partialKey, sorted,{organization:other}), /não autorizada/);
   await assert.rejects(receive(partialKey, [{...partialItem,quantity:4},fullItem]), /já utilizado/);
   await assert.rejects(receive(randomUUID(), [partialItem]), /escopo mudou/);
   assert.deepEqual(await Promise.all([balance(partial),balance(full),balance(absent)]),[5,1,0]);
   assert.deepEqual((await q('select quantity,quantity_before,quantity_after,created_by,notes from inventory_movements where product_model_template_id=$1',[partial])).rows,
     [{quantity:5,quantity_before:0,quantity_after:5,created_by:employee,notes:'Lote: '+partialKey}]);
   assert.equal((await q('select count(*)::int as count from inventory_movements where product_model_template_id=$1',[absentItem.id])).rows[0].count,0);
   await login(nomember);
   await assert.rejects(receive(randomUUID(),items),/não autorizado/);
   await login(null,'anon');
   await assert.rejects(receive(randomUUID(),items),/permission denied/);
  });
 }finally{await db.close();}
});
