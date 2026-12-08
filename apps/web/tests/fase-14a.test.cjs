/* eslint-disable @typescript-eslint/no-require-imports -- Node test runner CommonJS harness. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname, '..');
const org = { id: '10000000-0000-4000-8000-000000000001', name: 'Loja Teste' };
const customerId = '20000000-0000-4000-8000-000000000002';
const requestId = '30000000-0000-4000-8000-000000000003';

// Executa o TypeScript real com apenas fronteiras externas substituidas.
function loader(overrides = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(root, file);
    if (!/\.(ts|tsx|js|cjs)$/.test(file)) file += fs.existsSync(file + '.ts') ? '.ts' : '.tsx';
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }
    }).outputText;
    function localRequire(name) {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      if (name === 'server-only') return {};
      if (name.startsWith('@/')) return load('src/' + name.slice(2));
      if (name.startsWith('@assistencia/shared/')) return load(path.resolve(root, '../../packages/shared', name.slice('@assistencia/shared/'.length)));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name));
      return require(name);
    }
    new Function('require', 'module', 'exports', js)(localRequire, mod, mod.exports);
    return mod.exports;
  }
  return load;
}
function boundaries(client) {
  return {
    '@/lib/auth/queries': { getCurrentUser: async () => ({ id: customerId }), requireAuth: async () => ({ id: customerId }) },
    '@/lib/organization/queries': { getCurrentOrganization: async () => org, requireOrganization: async () => org },
    '@/lib/supabase/server': { createClient: async () => client },
    'next/cache': { revalidatePath() {} },
    'next/navigation': { redirect(url) { throw new Error('REDIRECT:' + url); } },
    'next/link': ({ children, href }) => React.createElement('a', { href }, children)
  };
}
function queryClient(resultFor) {
  return { from(table) {
    const query = new Proxy({}, { get(_, method) {
      if (method === 'then') return (resolve, reject) => Promise.resolve(resultFor(table)).then(resolve, reject);
      if (method === 'returns' || method === 'maybeSingle') return () => Promise.resolve(resultFor(table));
      return () => query;
    }});
    return query;
  }};
}
function form(values) { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; }

test('garantia mensal limita ao ultimo dia, incluindo ano bissexto', () => {
  const { calculateWarrantyExpiration: expiry } = loader()('src/lib/maintenance/warranty.ts');
  assert.equal(expiry('2026-01-31', 1, 'months'), '2026-02-28');
  assert.equal(expiry('2024-01-31', 1, 'months'), '2024-02-29');
  assert.equal(expiry('2026-08-31', 1, 'months'), '2026-09-30');
  assert.equal(expiry('2026-12-31', 2, 'months'), '2027-02-28');
  assert.equal(expiry('2026-01-31', 30, 'days'), '2026-03-02');
});

test('schemas: dados opcionais na rapida e modo de cliente na completa', () => {
  const schemas = loader()('src/lib/validations/maintenance.schema.ts');
  const base = { device_model: 'Samsung A14', reported_issue: 'Nao carrega' };
  for (const extra of [{}, { customer_name: 'Joao' }, { phone: '98999998888' }, { customer_name: '', phone: '' }]) {
    assert.equal(schemas.createQuickMaintenanceOrderSchema.safeParse({ ...base, ...extra }).success, true);
  }
  for (const extra of [{ phone: 'abc' }, { device_model: '' }, { reported_issue: '' }]) {
    assert.equal(schemas.createQuickMaintenanceOrderSchema.safeParse({ ...base, ...extra }).success, false);
  }
  const full = { device: { model: 'A14' }, reported_issue: 'Nao carrega' };
  assert.equal(schemas.createMaintenanceOrderSchema.safeParse({ ...full, customer_id: customerId }).success, true);
  assert.equal(schemas.createMaintenanceOrderSchema.safeParse({ ...full, customer_mode: 'new', customer_name: 'Joao' }).success, true);
  assert.equal(schemas.createMaintenanceOrderSchema.safeParse(full).success, false);
});

test('actions usam uma RPC e preservam tentativa e organizacao em reenvios', async () => {
  const calls = [];
  const client = { rpc(name, args) { calls.push({ name, args }); return { maybeSingle: async () => ({ data: { order_id: 'os-existente' }, error: null }) }; } };
  const actions = loader(boundaries(client))('src/app/(dashboard)/manutencoes/actions.ts');
  for (const extra of [{}, { customer_name: 'Joao' }, { phone: '98999998888' }]) {
    await assert.rejects(actions.createQuickMaintenanceOrderAction({}, form({ request_id: requestId, device_model: 'A14', reported_issue: 'Nao carrega', organization_id: 'outra', ...extra })), /REDIRECT:\/manutencoes\/os-existente/);
  }
  for (const extra of [{ customer_mode: 'existing', customer_id: customerId }, { customer_mode: 'new', customer_name: 'Novo Cliente' }]) {
    await assert.rejects(actions.createMaintenanceOrderAction({}, form({ request_id: requestId, model: 'A14', reported_issue: 'Nao carrega', ...extra })), /REDIRECT/);
  }
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.name === 'create_maintenance_intake_v3' && call.args.p_request_id === requestId && call.args.p_organization_id === org.id));
  assert.equal(calls[0].args.p_customer_phone, null);
  assert.equal(calls[3].args.p_customer_id, customerId);
  assert.equal(calls[4].args.p_customer_id, null);
});

test('previa e envio interpolam os dados reais da OS', () => {
  const load = loader();
  const { buildOrderMessageVariables } = load('src/lib/messages/order-variables.ts');
  const { interpolateMessageTemplate } = load('src/lib/messages/interpolation.ts');
  const variables = buildOrderMessageVariables({ organizationName: org.name, order: {
    order_number: 'OS-123456', status: 'recebido', expected_delivery_date: '2026-09-15',
    warranty_amount: 1, warranty_unit: 'months', warranty_expires_at: '2026-10-15',
    customers: { name: 'Maria Real', phone: '98999998888' }, devices: { model: 'Moto G32' }
  }});
  assert.equal(interpolateMessageTemplate('{{cliente_nome}} / {{aparelho_modelo}} / {{numero_ordem}} / {{data_entrega}}', variables), 'Maria Real / Moto G32 / OS-123456 / 15/09/2026');
});

test('WhatsApp com telefone retorna mensagem e sem telefone orienta completar cadastro', async () => {
  for (const phone of [null, '98999998888']) {
    const client = queryClient(table => ({ error: null, data: table === 'maintenance_orders' ? {
      id: 'os', order_number: 'OS-000001', status: 'recebido', expected_delivery_date: null,
      warranty_amount: null, warranty_unit: null, warranty_expires_at: null,
      customers: { id: customerId, name: 'Maria', phone }, devices: { model: 'Moto G32' }
    } : null }));
    const actions = loader(boundaries(client))('src/app/(dashboard)/mensagens/actions.ts');
    const result = await actions.logWhatsAppMessageAction('os', 'maintenance_received', {}, new FormData());
    if (!phone) {
      assert.match(result.error, /Informe um telefone/);
      assert.equal(result.whatsappUrl, undefined);
    } else {
      assert.match(result.whatsappUrl, /^https:\/\/wa.me\//);
      assert.match(result.messageBody, /Maria/);
    }
  }
});

test('migration ausente gera orientacao e mantem o identificador de tentativa', async () => {
  const client = { rpc() { return { maybeSingle: async () => ({ data: null, error: { code: 'PGRST202' } }) }; } };
  const actions = loader(boundaries(client))('src/app/(dashboard)/manutencoes/actions.ts');
  const result = await actions.createQuickMaintenanceOrderAction({}, form({ request_id: requestId, device_model: 'A14', reported_issue: 'Nao carrega' }));
  assert.match(result.error, /0027/);
  assert.equal(result.values.request_id, requestId);
});

test('conflito de telefone tem mensagem especifica nos dois fluxos sem ocultar outros erros', async () => {
  for (const error of [
    { code: '23505', message: 'duplicate key value violates unique constraint "customers_active_phone_normalized_unique"' },
    { code: '23505', message: 'duplicate key', details: 'Key (organization_id, phone_normalized) already exists.' },
    { code: '23505', message: 'duplicate key value violates unique constraint "maintenance_intake_request_unique"' },
    { code: 'SIMULATED_FAILURE', message: 'phone query failed' }
  ]) {
    const logged = [];
    const client = { rpc() { return { maybeSingle: async () => ({ data: null, error }) }; } };
    const actions = loader(boundaries(client))('src/app/(dashboard)/manutencoes/actions.ts');
    const originalError = console.error;
    console.error = (...args) => logged.push(args);
    try {
      const results = [
        await actions.createQuickMaintenanceOrderAction({}, form({ request_id: requestId, phone: '98999998888', device_model: 'A14', reported_issue: 'Nao carrega' })),
        await actions.createMaintenanceOrderAction({}, form({ request_id: requestId, customer_mode: 'new', customer_name: 'Nome atual', customer_phone: '98999998888', model: 'A14', reported_issue: 'Nao carrega' }))
      ];
      for (const result of results) {
        assert.match(result.error, error.code === '23505' && /phone/.test(error.message + error.details) ? /Este telefone já pertence/ : /Não foi possível confirmar a abertura/);
        assert.equal(result.values.request_id, requestId);
      }
      assert.equal(logged.length, 2);
      assert.ok(logged.every(args => args[1] === error));
    } finally { console.error = originalError; }
  }
});

test('WhatsApp prepara a mesma mensagem duas vezes e detecta bloqueio', async () => {
  let run, opened = 0; const feedbacks = [];
  const fakeReact = {
    useRef: value => ({ current: value }),
    useState: value => [value, next => feedbacks.push(next)],
    useActionState: fn => { run = fn; return [{}, fn, false]; }
  };
  const previousWindow = global.window;
  global.window = { open: () => { opened++; return { closed: false, location: {}, close() {} }; } };
  try {
    const { useWhatsAppAction } = loader({ react: fakeReact })('src/app/(dashboard)/mensagens/whatsapp-controls.tsx');
    const hook = useWhatsAppAction(async () => ({ whatsappUrl: 'https://wa.me/5598999998888?text=oi', messageBody: 'oi' }));
    for (let i = 0; i < 2; i++) { hook.prepare({ preventDefault() { assert.fail('Envio sequencial bloqueado'); } }); await run({}, new FormData()); }
    assert.equal(opened, 2);
    global.window.open = () => null;
    hook.prepare({ preventDefault() {} }); await run({}, new FormData());
    assert.match(feedbacks.at(-1), /bloqueada/);
  } finally { global.window = previousWindow; }
});

test('dashboard mantém autenticação pela organização antes de consultar métricas', async () => {
  for (const destination of ['/login', '/login?conta=pending']) {
    const mocks = boundaries({});
    delete mocks['@/lib/organization/queries'];
    mocks['@/lib/auth/queries'] = { requireAuth: async () => { throw new Error(destination); } };
    mocks['@/lib/supabase/server'] = { createClient: () => assert.fail('Sessão inválida não pode consultar métricas') };
    await assert.rejects(loader(mocks)('src/lib/dashboard/metrics.ts').getDashboardMetrics(), { message: destination });
  }
});

test('dashboard diferencia consulta vazia de erro e oculta valores com falha', async () => {
  const empty = queryClient(() => ({ data: [], error: null }));
  const ok = await loader(boundaries(empty))('src/lib/dashboard/metrics.ts').getDashboardMetrics();
  assert.equal(ok.errors.financial, false);
  assert.equal(ok.financial.totalRevenue, 0);
  const failed = queryClient(() => ({ data: null, error: { code: 'SIMULATED_FAILURE' } }));
  const mocks = boundaries(failed);
  const metricsModule = loader(mocks)('src/lib/dashboard/metrics.ts');
  const metrics = await metricsModule.getDashboardMetrics();
  assert.ok(Object.values(metrics.errors).every(Boolean));
  const page = loader({ ...mocks, '@/lib/dashboard/metrics': { ...metricsModule, getDashboardMetrics: async () => metrics } })('src/app/(dashboard)/dashboard/page.tsx');
  const html = renderToStaticMarkup(await page.default({}));
  assert.match(html, /valores estão indisponíveis/);
  assert.doesNotMatch(html, /R\$.*0,00/);
  assert.doesNotMatch(html, /Nenhuma manutencao atrasada/);
});

test('reposicao com erro nao oferece lista vazia para copiar', async () => {
  const mocks = boundaries(queryClient(() => ({ data: null, error: {} })));
  const page = loader({ ...mocks, '../../saidas/actions': { getMonthlyRestockReport: async () => ({ error: 'Falha simulada', report: { month: '2026-09', rows: [], totalQuantity: 0, totalSold: 0, topCategory: null } }) } })('src/app/(dashboard)/relatorios/reposicao/page.tsx');
  const html = renderToStaticMarkup(await page.default({}));
  assert.match(html, /Falha simulada/);
  assert.doesNotMatch(html, /Copiar lista|Nenhum item vendido|Total vendido/);
});

test('edicao de venda calcula total no servidor e limita por organizacao', async () => {
  let updated; const filters = [];
  const q = new Proxy({}, { get(_, method) {
    if (method === 'update') return values => { updated = values; return q; };
    if (method === 'eq') return (...args) => { filters.push(args); return q; };
    if (method === 'maybeSingle') return async () => ({ data: { id: customerId }, error: null });
    return () => q;
  }});
  const actions = loader(boundaries({ from: () => q }))('src/app/(dashboard)/saidas/actions.ts');
  const result = await actions.updateProductOutflowAction(customerId, {}, form({ category: 'case', custom_model_name: 'Moto G32', quantity: '3', unit_price: '25,50', sold_at: '2026-09-09', notes: 'Corrigido' }));
  assert.equal(result.success, 'Saida atualizada.');
  assert.equal(updated.total_price, 76.5);
  assert.equal(updated.notes, 'Corrigido');
  assert.ok(filters.some(([field, value]) => field === 'organization_id' && value === org.id));
  const { getSuggestedUnitPrice } = loader()('src/lib/products/format.ts');
  assert.equal(getSuggestedUnitPrice('case', { default_price: '25.50' }), 25.5);
});

test('criação normal e rápida podem abrir as fotos só depois de salvar a OS', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { maybeSingle: async () => ({ data: { order_id: customerId }, error: null }) };
  } };
  const actions = loader(boundaries(client))('src/app/(dashboard)/manutencoes/actions.ts');
  const values = { request_id: requestId, reported_issue: 'Tela trincada', open_device_photos: '1' };
  const redirect = new RegExp('REDIRECT:/manutencoes/' + customerId + '\\?fotos=1$');
  await assert.rejects(actions.createQuickMaintenanceOrderAction({}, form({ ...values, device_model: 'A14' })), redirect);
  await assert.rejects(actions.createMaintenanceOrderAction({}, form({ ...values, model: 'A14', customer_id: customerId })), redirect);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ name }) => name === 'create_maintenance_intake_v3'));
  assert.equal(calls[0].args.p_customer_id, null);
  assert.equal(calls[0].args.p_customer_phone, null);
  assert.equal(calls[0].args.p_quick, true);
});

test('imagem real é decodificada, orientada e gravada em JPEG sem EXIF', async () => {
  const sharp = require('sharp');
  const { prepareMaintenancePhoto } = loader()('src/lib/maintenance/device-photo-image.ts');
  const original = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const photo = new File([original], 'foto.jpg', { type: 'image/jpeg' });
  const sanitized = await prepareMaintenancePhoto(photo);
  const metadata = await sharp(sanitized).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.deepEqual([metadata.width, metadata.height], [20, 40]);
  assert.equal(metadata.exif, undefined);
  const png = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: 'white' } }).png().toBuffer();
  assert.equal((await sharp(await prepareMaintenancePhoto(new File([png], 'imagem.png'))).metadata()).width, 2560);
  for (const invalid of [
    new File(['<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"></svg>'], 'foto.jpg', { type: 'image/jpeg' }),
    new File(['corrompido'], 'foto.png', { type: 'image/png' }),
    new File([Buffer.alloc(3 * 1024 * 1024 + 1)], 'grande.jpg')
  ]) await assert.rejects(prepareMaintenancePhoto(invalid));
});

test('ação de fotos só informa sucesso após confirmação; repetição conserva chave e vínculo', async () => {
  const calls = [];
  const uploads = [];
  const stored = new Set();
  let ready = false;
  let finalize = false;
  let reservationError;
  const admin = {
    rpc(name, args) {
      calls.push({ name, args });
      return { single: async () => reservationError && !args.p_complete ? { error: { code: reservationError } } : {
        data: { object_path: 'caminho-reservado.jpg', complete: args.p_complete ? (ready = finalize && stored.size > 0) : ready }
      } };
    },
    storage: { from: bucket => ({ upload: async (key, bytes, options) => {
      uploads.push({ bucket, key, size: bytes.length, options });
      if (stored.has(key)) return { error: { statusCode: '409' } };
      stored.add(key);
      throw new Error('Resposta perdida após gravar o arquivo');
    } }) }
  };
  const load = loader({ ...boundaries({}), '@/lib/supabase/admin': { createAdminClient: () => admin } });
  const { saveMaintenancePhoto } = load('src/app/(dashboard)/manutencoes/device-photo-actions.ts');
  const sharp = require('sharp');
  const image = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).png().toBuffer();
  const data = form({ orderId: customerId, operationId: requestId, position: 'front', stage: 'intake', organization_id: 'forjada' });
  data.set('photo', new File([image], 'foto.png', { type: 'image/png' }));
  reservationError = '42501';
  assert.match((await saveMaintenancePhoto(data)).error, /acesso/);
  assert.equal(uploads.length, 0);
  reservationError = undefined;
  assert.equal((await saveMaintenancePhoto(data)).retry, true);
  finalize = true;
  assert.deepEqual(await saveMaintenancePhoto(data), { saved: true });
  assert.deepEqual(await saveMaintenancePhoto(data), { saved: true });
  assert.equal(uploads.length, 2);
  assert.equal(stored.size, 1);
  assert.ok(uploads.every(({ bucket, key, options }) =>
    bucket === 'maintenance-photos' && key === 'caminho-reservado.jpg' && options.upsert === false));
  assert.ok(calls.every(({ args }) => args.p_org === org.id && args.p_order === customerId
    && args.p_actor === customerId && args.p_operation === requestId && args.p_sha256.length === 64));

  const denied = loader({
    ...boundaries({}), '@/lib/auth/queries': { requireAuth: async () => { throw new Error('LOGIN'); } },
    '@/lib/supabase/admin': { createAdminClient() { assert.fail('cliente privilegiado sem sessão'); } }
  })('src/app/(dashboard)/manutencoes/device-photo-actions.ts');
  await assert.rejects(denied.saveMaintenancePhoto(data), /LOGIN/);
});

test('rota de foto exige o par OS e foto e assina somente após encontrar registro visível', async () => {
  let returned;
  const where = [];
  let signatures = 0;
  const query = { select: () => query, not: () => query, eq(key, value) { where.push([key,value]); return query; },
    maybeSingle: async () => ({ data: returned }) };
  const load = loader(boundaries({
    from: () => query,
    storage: { from(bucket) { assert.equal(bucket, 'maintenance-photos'); return {
      async createSignedUrl(key, seconds) {
        signatures++;
        assert.equal(key, 'arquivo.jpg');
        assert.equal(seconds, 60);
        return { data: { signedUrl: 'https://storage.example/temporaria' } };
      }
    }; } }
  }));
  const { GET } = load('src/app/(dashboard)/manutencoes/[id]/fotos/[photoId]/route.ts');
  const context = { params: Promise.resolve({ id: customerId, photoId: requestId }) };
  assert.equal((await GET(new Request('https://app.example'), context)).status, 404);
  assert.equal(signatures, 0);
  assert.deepEqual(where, [['organization_id',org.id],['order_id',customerId],['id',requestId]]);
  returned = { object_path: 'arquivo.jpg' };
  const response = await GET(new Request('https://app.example'), context);
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Location'), 'https://storage.example/temporaria');
  assert.equal(signatures, 1);
});

test('pop-up mantém duas posições independentes, cancela sem upload e serializa o botão salvar', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 40, height: 20, close() {} }) });
  t.after(() => previous ? Object.defineProperty(globalThis, 'createImageBitmap', previous) : delete globalThis.createImageBitmap);
  const hooks = [];
  let cursor = 0;
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  const load = loader({
    react: {
      ...React,
      useEffect() {},
      useCallback(callback) { return callback; },
      useId: () => 'device-photo-test',
      useRef(value) { return hooks[cursor++] ??= { current: value }; },
      useState(value) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = value;
        return [hooks[index], next => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
      }
    },
    'next/navigation': { useRouter: () => ({ refresh() {} }) },
    './device-photo-actions': { async recoverMaintenancePhotos(id) { assert.equal(id, customerId); return { recovered: 1 }; }, async saveMaintenancePhoto(data) {
      calls.push(data);
      await gate;
      return { saved: true };
    } }
  });
  const { DevicePhotoDialog } = load('src/app/(dashboard)/manutencoes/device-photo-dialog.tsx');
  function collect(tree, predicate) {
    if (!React.isValidElement(tree)) return [];
    return [ ...(predicate(tree) ? [tree] : []),
      ...React.Children.toArray(tree.props.children).flatMap(child => collect(child, predicate))];
  }
  function view() {
    cursor = 0;
    const tree = DevicePhotoDialog({ orderId: customerId, stage: 'intake' });
    collect(tree, el => el.type === 'dialog')[0].props.ref.current = dialog;
    return tree;
  }
  const fields = () => collect(view(), el => el.type === 'input');
  const button = text => collect(view(), el => el.type === 'button' && el.props.children === text)[0];
  const open = () => collect(view(), el => el.props['aria-haspopup'] === 'dialog')[0].props.onClick();
  const preview = () => collect(view(), el => typeof el.props.src === 'string' && el.props.src.startsWith('blob:'));
  async function take(index, name, type = 'image/jpeg') {
    fields()[index].props.onChange({ currentTarget: { files: [new File([name], name, { type })], value: name } });
    await new Promise(resolve => setImmediate(resolve));
  }

  open();
  assert.equal(dialog.open, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(collect(view(), el => el.props.children === 'Uma foto de um envio anterior foi recuperada.').length);
  assert.equal(calls.length, 0);
  assert.equal(fields().length, 2);
  assert.ok(fields().every(field => field.props.accept === 'image/*' && field.props.capture === 'environment'));
  await take(0, 'frente.jpg');
  await take(1, 'traseira.jpg');
  assert.deepEqual(preview().map(({ props }) => props.alt), ['Prévia da foto frontal do aparelho','Prévia da foto traseira do aparelho']);
  const original = preview().map(({ props }) => props.src);
  await take(0, 'refeita.jpg');
  assert.notEqual(preview()[0].props.src, original[0]);
  assert.equal(preview()[1].props.src, original[1]);
  await take(1, 'inválida.svg', 'image/svg+xml');
  assert.equal(preview()[1].props.src, original[1]);
  assert.equal(collect(view(), el => el.props.role === 'alert').length, 1);
  button('Cancelar').props.onClick();
  assert.equal(dialog.open, false);
  assert.equal(preview().length, 0);
  assert.equal(calls.length, 0);

  open();
  await take(1, 'somente-traseira.jpg');
  const submit = button('Salvar fotos').props.onClick;
  const first = submit();
  await submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].get('position'), 'rear');
  assert.equal(calls[0].get('orderId'), customerId);
  assert.equal(button('Salvando fotos…').props.disabled, true);
  release();
  await first;
  assert.equal(dialog.open, false);
});

test('recuperação da foto após recarga usa apenas OS e identidade da sessão', async () => {
  const calls = [];
  const refreshes = [];
  const load = loader({
    ...boundaries({}),
    'next/cache': { revalidatePath: value => refreshes.push(value) },
    '@/lib/supabase/admin': { createAdminClient: () => ({ rpc(name, args) {
      calls.push({ name, args });
      return { data: calls.length === 1 ? 1 : 0 };
    } }) }
  });
  const { recoverMaintenancePhotos } = load('src/app/(dashboard)/manutencoes/device-photo-actions.ts');
  assert.deepEqual(await recoverMaintenancePhotos('inválida'), { error: true });
  assert.deepEqual(await recoverMaintenancePhotos(customerId), { recovered: 1 });
  assert.deepEqual(await recoverMaintenancePhotos(customerId), { recovered: 0 });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ name, args }) => name === 'recover_maintenance_photos'
    && args.p_org === org.id && args.p_actor === customerId && args.p_order === customerId));
  assert.deepEqual(refreshes, ['/manutencoes/' + customerId]);
});

test('dashboard mantém a receita e soma resultado somente das OS entregues com preço e custo no período',async()=>{
  const make=(id,status,delivered_at,final_price,maintenance_cost)=>({id,status,delivered_at,final_price,maintenance_cost,customer_id:'c',created_at:'2026-12-01T12:00:00Z'});
  const rows=[
    make('a','entregue','2026-12-04T12:00:00Z',180,'65.00'),
    make('b','entregue','2026-12-04T12:00:00Z',200,null),
    make('c','entregue','2026-12-04T12:00:00Z',80,'100.00'),
    make('d','entregue','2026-12-04T12:00:00Z',null,'30.00'),
    make('e','cancelado','2026-12-04T12:00:00Z',100,0),
    make('f','entregue','2026-11-04T12:00:00Z',200,0)
  ];
  const client=queryClient(table=>({error:null,data:table==='maintenance_orders'?rows:[]}));
  const {getDashboardMetrics}=loader(boundaries(client))('src/lib/dashboard/metrics.ts');
  const data=await getDashboardMetrics({period:'custom',start:'2026-12-01',end:'2026-12-10'});
  assert.equal(data.financial.maintenanceRevenue,460);
  assert.deepEqual(data.financial.maintenanceCosts,{totalCost:19500n,gross:9500n,complete:2,reported:3,pending:1});
});

test('indicador de lucro usa os limites do dashboard e explica a cobertura parcial', async () => {
  const row = { id: 'a', status: 'entregue', delivered_at: '2026-12-05T12:00:00Z',
    created_at: '2026-12-04T12:00:00Z', final_price: 200, maintenance_cost: 4 };
  const client = queryClient(table => ({ data: table === 'maintenance_orders' ? [row] : [], error: null }));
  let rpcFailed = false;
  const calls = [];
  client.rpc = (name, args) => {
    calls.push({ name, args });
    return { single: async () => rpcFailed ? { data: null, error: { code: 'RPC_UNAVAILABLE' } } : ({
      data: { delivered_count: 5001, priced_count: 5000, complete_count: 4999, gross_cents: '-7005' },
      error: null
    }) };
  };
  const mocks = boundaries(client);
  const metricsModule = loader(mocks)('src/lib/dashboard/metrics.ts');
  const options = { period: 'custom', start: '2026-12-01', end: '2026-12-10' };
  let metrics = await metricsModule.getDashboardMetrics(options);
  assert.deepEqual(calls, [{ name: 'get_dashboard_maintenance_profit', args: {
    p_organization_id: org.id, p_start: '2026-12-01T03:00:00.000Z', p_end_exclusive: '2026-12-11T03:00:00.000Z'
  } }]);
  const page = loader({ ...mocks, '@/lib/dashboard/metrics': {
    ...metricsModule, getDashboardMetrics: async () => metrics
  } })('src/app/(dashboard)/dashboard/page.tsx');
  const html = renderToStaticMarkup(await page.default({}));
  assert.match(html, /Lucro registrado das manutenções/);
  assert.match(html, /R\$\s*70,05/);
  assert.match(html, /4\.999 de 5\.001 OS entregues/);
  assert.match(html, /Cobertura parcial\. Prejuízo/);
  assert.match(html, /Custos informados/);
  assert.match(html, /5\.000 OS/);
  assert.doesNotMatch(html, /Resultado bruto das OS|R\$\s*196,00/);

  rpcFailed = true;
  metrics = await metricsModule.getDashboardMetrics(options);
  const unavailable = renderToStaticMarkup(await page.default({}));
  assert.match(unavailable, /Não foi possível consultar o resultado deste período/);
  assert.match(unavailable, /R\$\s*4,00/);
  assert.doesNotMatch(unavailable, /Resultado bruto das OS|R\$\s*196,00/);
});

test('indicador diferencia resultado zero, ausência de pares e resposta inválida', () => {
  const { parseMaintenanceProfit } = loader({})('src/lib/dashboard/maintenance-profit.ts');
  const row = { delivered_count: 1, priced_count: 1, complete_count: 1, gross_cents: '0' };
  assert.equal(parseMaintenanceProfit(row).gross, 0n);
  assert.equal(parseMaintenanceProfit({ ...row, gross_cents: '90071992547409931' }).gross, 90071992547409931n);
  assert.equal(parseMaintenanceProfit({ ...row, complete_count: 0, gross_cents: null }).gross, null);
  assert.equal(parseMaintenanceProfit({ ...row, complete_count: 2 }), null);
  assert.equal(parseMaintenanceProfit(null), null);
});

test('nova manutenção renderiza o cadastro rápido compartilhado e envia o cliente selecionado apenas ao confirmar a OS', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { maybeSingle: async () => ({ data: { order_id: 'ordem-confirmada' }, error: null }) };
  } };
  const load = loader(boundaries(client));
  const NovaManutencaoPage = load('src/app/(dashboard)/manutencoes/nova/page.tsx').default;
  const page = await NovaManutencaoPage();
  const maintenance = React.Children.toArray(page.props.children).find(child => child.type?.name === 'MaintenanceForm');
  const html = renderToStaticMarkup(page);
  assert.match(html, /name="customer_id" value=""/);
  assert.match(html, /Digite o nome ou telefone/);
  assert.match(html, /<button type="button"[^>]*>Novo cliente<\/button>/);
  assert.equal((html.match(/<form\b/g) ?? []).length, 1);
  assert.equal(calls.length, 0);

  await assert.rejects(maintenance.props.action({}, form({
    request_id: maintenance.props.requestId,
    customer_id: customerId,
    model: 'A14',
    reported_issue: 'Sem imagem',
    estimated_price: '150,00',
    maintenance_cost: '45,00',
    additional_warranty_amount: '30',
    additional_warranty_unit: 'days',
    internal_notes: 'Aguardar autorização'
  })), /REDIRECT:\/manutencoes\/ordem-confirmada/);
  assert.equal(calls.length, 1);
  const [{ name, args }] = calls;
  assert.equal(name, 'create_maintenance_intake_v3');
  assert.equal(args.p_customer_id, customerId);
  assert.equal(args.p_customer_name, null);
  assert.equal(args.p_customer_phone, null);
  assert.equal(args.p_organization_id, org.id);
  assert.equal(args.p_quick, false);
  assert.equal(args.p_input.device.model, 'A14');
  assert.equal(args.p_input.reported_issue, 'Sem imagem');
  assert.equal(args.p_input.estimated_price, 150);
  assert.equal(args.p_input.maintenance_cost, '45.00');
  assert.equal(args.p_input.additional_warranty_amount, 30);
  assert.equal(args.p_input.additional_warranty_unit, 'days');
  assert.equal(args.p_input.internal_notes, 'Aguardar autorização');
});

test('Manutenção Rápida vincula pelo ID confirmado e preserva o atendimento sem cliente', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { maybeSingle: async () => ({ data: { order_id: 'rapida' }, error: null }) };
  } };
  const load = loader(boundaries(client));
  const { QuickMaintenanceForm } = load('src/app/(dashboard)/manutencoes/rapida/quick-maintenance-form.tsx');
  const html = renderToStaticMarkup(React.createElement(QuickMaintenanceForm, { requestId }));
  assert.match(html, /Novo cliente/);
  assert.match(html, /name="customer_id" value=""/);
  assert.match(html, /name="phone"/);

  const { createQuickMaintenanceOrderAction } = load('src/app/(dashboard)/manutencoes/actions.ts');
  const input = { request_id: requestId, device_model: 'A14', reported_issue: 'Sem imagem', quick_notes: 'Observação' };
  const selected = { customer_id: customerId, customer_name: 'Outro', phone: 'invalid',
    customer_address: 'Outro endereço', customer_address_action: 'clear', customer_address_customer_id: 'invalid' };
  await assert.rejects(createQuickMaintenanceOrderAction({}, form({ ...input, ...selected })), /REDIRECT/);
  await assert.rejects(createQuickMaintenanceOrderAction({}, form(input)), /REDIRECT/);
  assert.match((await createQuickMaintenanceOrderAction({}, form({ ...input, customer_id: 'invalid' }))).error, /cliente válido/);
  assert.equal(calls.length, 2);
  const linked = calls[0].args;
  assert.equal(linked.p_customer_id, customerId);
  assert.equal(linked.p_customer_name, null);
  assert.equal(linked.p_customer_phone, null);
  assert.equal(linked.p_input.customer_address_action, undefined);
  assert.equal(linked.p_input.internal_notes, input.quick_notes);
  assert.equal(linked.p_quick, true);
  assert.equal(calls[1].args.p_customer_id, null);
  assert.match(calls[1].args.p_input.internal_notes, /Criada sem dados de cliente/);
});
