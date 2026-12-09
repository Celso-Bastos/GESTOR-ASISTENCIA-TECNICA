/* eslint-disable @typescript-eslint/no-require-imports -- Node test runner CommonJS harness. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname, '..');
const org = '10000000-0000-4000-8000-000000000001';
const model = '20000000-0000-4000-8000-000000000001';
function loader(overrides = {}, browserGlobals = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(root, file);
    if (!/\.(ts|tsx)$/.test(file)) file += fs.existsSync(file + '.ts') ? '.ts' : '.tsx';
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true
    } }).outputText;
    function req(name) {
      if (Object.hasOwn(overrides,name)) return overrides[name];
      if (name === 'server-only') return {};
      if (name.startsWith('@/')) return load('src/' + name.slice(2));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file),name));
      return require(name);
    }
    new Function('require', 'module', 'exports', ...Object.keys(browserGlobals), code)(
      req, mod, mod.exports, ...Object.values(browserGlobals)
    );
    return mod.exports;
  }
  return load;
}
const item = (extra = {}) => ({ id:model, category:'case', model_name:'A05', stock_quantity:3, minimum_stock:5, unit_cost:4, default_price:15, is_active:true, ...extra });
const form = values => { const data = new FormData(); for (const [key,value] of Object.entries(values)) data.set(key,value); return data; };
const boundaries = client => ({
  '@/lib/auth/queries': { requireAuth:async()=>({id:model}),getCurrentUser:async()=>({id:model}) },
  '@/lib/organization/queries': { requireOrganization:async()=>({id:org}),getCurrentOrganization:async()=>({id:org}) },
  '@/lib/supabase/server': {createClient:async()=>client},
  'next/cache': {revalidatePath(){}},
  'next/link': ({href,children,...props})=>React.createElement('a',{href,...props},children)
});

test('leituras de estoque mantêm autenticação pela organização antes do acesso aos dados', async () => {
  for (const destination of ['/login', '/login?conta=pending']) {
    const mocks = boundaries({});
    delete mocks['@/lib/organization/queries'];
    mocks['@/lib/auth/queries'] = { requireAuth: async () => { throw new Error(destination); } };
    mocks['@/lib/supabase/server'] = { createClient: () => assert.fail('Sessão inválida não pode consultar estoque') };
    const load = loader(mocks);
    const actions = load('src/app/(dashboard)/estoque/actions.ts');
    await assert.rejects(actions.getInventoryItems(), { message: destination });
    await assert.rejects(actions.getInventoryMovements(), { message: destination });
    await assert.rejects(load('src/app/(dashboard)/estoque/[id]/page.tsx').default({
      params: Promise.resolve({ id: model }), searchParams: Promise.resolve({})
    }), { message: destination });
  }
});

test('status único: negativo, esgotado, baixo inclusive no mínimo, OK',()=>{
  const {getStockStatus}=loader()('src/lib/products/inventory.ts');
  for (const [quantity,minimum,status] of [[-1,5,'NEGATIVO'],[0,0,'ESGOTADO'],[3,5,'BAIXO'],[5,5,'BAIXO'],[6,5,'OK'],[1,0,'OK']]) assert.equal(getStockStatus(quantity,minimum),status);
});
test('valor ignora saldo negativo e custo ausente; reposição usa déficit e categorias reais',()=>{
  const {getInventorySummary,getStockRestock,formatStockRestockList}=loader()('src/lib/products/inventory.ts');
  const items=[item(),item({id:'b',stock_quantity:-1}),item({id:'c',stock_quantity:0,unit_cost:null}),item({id:'d',stock_quantity:10,unit_cost:null}),item({id:'e',is_active:false})];
  assert.deepEqual(getInventorySummary(items),{units:15,needingRestock:3,empty:1,negative:1,value:24});
  assert.deepEqual(getStockRestock(items).map(i=>i.suggested),[2,6,5]);
  const text=formatStockRestockList(items);
  assert.match(text,/Olá![\s\S]*Case[\s\S]*A05 — repor 6/);
  assert.doesNotMatch(text,/WhatsApp/);
});
test('schema recusa frações, custo inválido, vazio e entrada zero; contagem zero é aceita',()=>{
  const {inventoryMovementSchema:s}=loader()('src/lib/validations/inventory.schema.ts');
  const base={model_id:model,movement_type:'entry',quantity:'10',unit_cost:'3,50',reason:'',notes:''};
  assert.equal(s.parse(base).unit_cost,3.5);
  for(const extra of [{quantity:'1.5'},{quantity:'0'},{quantity:'-1'},{quantity:''},{quantity:'abc'},{unit_cost:'inválido'},{unit_cost:'-1'},{quantity:'2147483648'},{movement_type:'outflow'}]) assert.equal(s.safeParse({...base,...extra}).success,false,JSON.stringify(extra));
  assert.equal(s.safeParse({...base,movement_type:'opening_balance',quantity:'0'}).success,true);
  assert.equal(s.safeParse({...base,movement_type:'adjustment',quantity:'0',reason:'Contagem'}).success,true);
  assert.equal(s.safeParse({...base,movement_type:'adjustment'}).success,false);
});
test('action envia uma RPC com organização do servidor, sem calcular saldo no cliente',async()=>{
  const calls=[];
  const client={rpc:async(name,args)=>{calls.push([name,args]);return {data:30,error:null};}};
  const {registerInventoryMovementAction:action}=loader(boundaries(client))('src/app/(dashboard)/estoque/actions.ts');
  const input={model_id:model,movement_type:'entry',quantity:'10',unit_cost:'3,50',reason:'Reposição',notes:'Novembro',organization_id:'OUTRA',quantity_after:'999'};
  assert.match((await action({},form(input))).success,/Saldo atual: 30/);
  assert.deepEqual(calls,[['register_inventory_movement',{p_organization_id:org,p_model_id:model,p_movement_type:'entry',p_quantity:10,p_unit_cost:3.5,p_reason:'Reposição',p_notes:'Novembro'}]]);
  assert.ok((await action({},form({...input,quantity:'1.5'}))).error);assert.equal(calls.length,1);
});
test('criação permite saldo inicial; edição do produto só envia metadados de estoque',()=>{
  const s=loader()('src/lib/validations/product.schema.ts');
  const base={category:'case',model_name:'A05',minimum_stock:'5',unit_cost:'4,00',initial_stock:'20'};
  assert.equal(s.createProductModelTemplateSchema.parse(base).initial_stock,20);
  const edited=s.updateProductModelTemplateSchema.parse({...base,id:model,stock_quantity:999});
  assert.equal(edited.minimum_stock,5);assert.equal(edited.unit_cost,4);
  assert.ok(!Object.hasOwn(edited,'stock_quantity'));assert.ok(!Object.hasOwn(edited,'initial_stock'));
  for(const extra of [{minimum_stock:'-1'},{minimum_stock:'1.5'},{unit_cost:'abc'},{initial_stock:'1.5'}]) assert.equal(s.createProductModelTemplateSchema.safeParse({...base,...extra}).success,false);
});
test('visão geral apresenta ações, preços distintos, badges sem cores fixas e cards responsivos',()=>{
  const load=loader(boundaries({}));
  const {InventoryOverview}=load('src/app/(dashboard)/estoque/inventory-overview.tsx');
  const html=renderToStaticMarkup(React.createElement(InventoryOverview,{items:[item({stock_quantity:-1})]}));
  for(const text of ['Produtos para repor','ESTOQUE NEGATIVO','Entrada','Saída','Ajustar','Histórico','Definir estoque inicial','Custo / Preço de venda']) assert.ok(html.includes(text),text);
  assert.ok(html.includes(`/saidas/nova?modelo=${model}`));assert.match(html,/border-danger-line/);assert.match(html,/grid-cols-2/);assert.doesNotMatch(html,/<table/);
});
test('consulta de estoque pagina por organização',async()=>{
  const filters=[];let batch=0;
  const query=new Proxy({}, {get(_,key){
    if(key==='returns')return async()=>({data:batch++===0?Array.from({length:500},()=>item()):[item({id:'last'})],error:null});
    return (...args)=>{filters.push([key,...args]);return query;};
  }});
  const actions=loader(boundaries({from:()=>query}))('src/app/(dashboard)/estoque/actions.ts');
  const result=await actions.getInventoryItems();assert.equal(result.items.length,501);
  assert.ok(filters.some(f=>f[0]==='eq'&&f[1]==='organization_id'&&f[2]===org));
  assert.ok(filters.some(f=>f[0]==='range'&&f[1]===500&&f[2]===999));
});

test('falha em página posterior não apresenta estoque parcial ou lista para copiar',async()=>{
  let batch=0;
  const query=new Proxy({}, {get(_,key){
    if(key==='returns')return async()=>batch++===0?{data:Array.from({length:500},()=>item()),error:null}:{data:null,error:{code:'SIMULATED_FAILURE'}};
    return ()=>query;
  }});
  const load=loader(boundaries({from:()=>query}));
  const result=await load('src/app/(dashboard)/estoque/actions.ts').getInventoryItems();
  assert.deepEqual(result.items,[]);assert.ok(result.error);
  const pageLoader=loader({...boundaries({}), 'next/navigation':{useRouter:()=>({refresh(){}})}, '../actions':{getInventoryItems:async()=>result}});
  const page=pageLoader('src/app/(dashboard)/estoque/reposicao/page.tsx').default;
  const html=renderToStaticMarkup(await page());
  assert.match(html,/Não foi possível carregar/);assert.doesNotMatch(html,/Copiar lista|Nenhum produto abaixo/);
});

test('histórico mantém nome de produto arquivado e paginação sem edição da auditoria',async()=>{
  const m={id:'movement',product_model_template_id:model,movement_type:'adjustment',quantity:2,quantity_before:3,quantity_after:5,created_at:'2026-11-19T14:00:00Z',created_by:model,created_by_name:'Celso',unit_cost:null,reason:'Cancelamento de saída',notes:'Conferido',product_outflow_id:'sale',product_model_templates:{model_name:'A05 arquivado'}};
  const load=loader({...boundaries({}), '../actions':{
    getInventoryItems:async()=>({items:[]}),getInventoryMovements:async()=>({movements:[m],hasMore:true})
  }});
  const Page=load('src/app/(dashboard)/estoque/movimentacoes/page.tsx').default;
  const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({modelo:model,pagina:'2'})}));
  for(const text of ['A05 arquivado','Celso','Cancelamento de saída','+2','3 → 5','Anterior','Próxima']) assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/>Editar<|>Excluir</);
});

test('proxy deixa Next produzir o payload de actions sem perder proteção de GET/POST comuns',async()=>{
  const {NextRequest,NextResponse}=require('next/server');
  for(const status of ['approved','pending','rejected','blocked',null]) {
    const response=NextResponse.next();
    response.cookies.set('session-cookie','test-only-session');
    const {proxy}=loader({
      '@/lib/supabase/middleware':{
        updateSession:async()=>({response,supabase:{rpc:async()=>({data:status,error:null})},user:status?{id:model}:null}),
        hasOrganizationMembership:async()=>true
      }
    })('src/proxy.ts');
    for(const route of [`/estoque/${model}?tipo=entry`,'/estoque','/clientes','/manutencoes','/saidas']) {
      for(const [method,headers,isAction] of [['GET',{},false],['POST',{},false],['GET',{'next-action':'test-action'},false],['POST',{'next-action':'test-action'},true]]) {
        const result=await proxy(new NextRequest('http://localhost:3000'+route,{method,headers}));
        if(isAction||status==='approved') {
          assert.equal(result,response,`${status} ${method} ${route}: action precisa chegar ao handler do Next`);
          assert.equal(result.headers.get('location'),null);
        } else {
          assert.equal(result.status,307);
          assert.equal(result.headers.get('location'),'http://localhost:3000/login'+(status?'?conta='+status:''));
        }
        assert.equal(result.cookies.get('session-cookie').value,'test-only-session');
      }
    }
  }
});

test('action de estoque bloqueia sessão expirada ou conta sem aprovação antes de consultar organização ou movimentar',async()=>{
  for(const status of [null,'pending','rejected','blocked']) {
    let rpcCalls=0;
    const client={
      auth:{getUser:async()=>({data:{user:status?{id:model}:null},error:null})},
      rpc:async name=>{assert.equal(name,'get_account_access_status');rpcCalls++;return {data:status,error:null};},
      from(){assert.fail('Conta sem acesso não pode consultar a organização ou o estoque');}
    };
    const {registerInventoryMovementAction:action}=loader({
      '@/lib/supabase/server':{createClient:async()=>client},
      'next/navigation':{redirect(url){throw new Error('REDIRECT:'+url);}},
      'next/cache':{revalidatePath(){assert.fail('Não pode revalidar após rejeitar acesso');}}
    })('src/app/(dashboard)/estoque/actions.ts');
    await assert.rejects(action({},form({model_id:model,movement_type:'entry',quantity:'10'})),
      new RegExp('REDIRECT:/login'+(status?'\\?conta='+status:'')));
    assert.equal(rpcCalls,status?1:0);
  }
});

test('página aguarda params/searchParams, restringe consultas à organização e passa somente props simples ao formulário',async()=>{
  for(const [tipo,expected] of [['opening_balance','opening_balance'],['entry','entry'],['adjustment','adjustment'],['inválido','entry'],[['entry','adjustment'],'entry']]) {
    const calls=[];
    const client={from(table){
      const query=new Proxy({}, {get(_,key){
        if(key==='maybeSingle')return async()=>({data:table==='product_model_templates'?item():{id:'opening'},error:null});
        return (...args)=>{calls.push([table,key,...args]);return query;};
      }});
      return query;
    }};
    const {default:Page}=loader(boundaries(client))('src/app/(dashboard)/estoque/[id]/page.tsx');
    const element=await Page({params:Promise.resolve({id:model}),searchParams:Promise.resolve({tipo})});
    const component=React.Children.toArray(element.props.children).find(child=>child.type?.name==='InventoryMovementForm');
    assert.deepEqual(component.props,{item:{id:model},initialType:expected,hasOpening:true});
    assert.deepEqual(JSON.parse(JSON.stringify(component.props)),component.props);
    for(const table of ['product_model_templates','inventory_movements']) {
      assert.ok(calls.some(c=>c[0]===table&&c[1]==='eq'&&c[2]==='organization_id'&&c[3]===org));
    }
  }
});

test('página diferencia produto inexistente de falha de schema sem exibir formulário incompleto',async()=>{
  for(const [table,error] of [['product_model_templates',{code:'42703'}],['inventory_movements',{code:'PGRST205'}],['inventory_movements',{code:'42501'}],['product_model_templates',null]]) {
    const client={from(name){
      const query=new Proxy({}, {get(_,key){
        if(key==='maybeSingle')return async()=>({data:name===table?null:item(),error:name===table?error:null});
        return ()=>query;
      }});
      return query;
    }};
    const {default:Page}=loader({...boundaries(client),'next/navigation':{notFound(){throw new Error('NOT_FOUND');}}})('src/app/(dashboard)/estoque/[id]/page.tsx');
    const run=()=>Page({params:Promise.resolve({id:model}),searchParams:Promise.resolve({})});
    if(!error) { await assert.rejects(run(),/NOT_FOUND/);continue; }
    const html=renderToStaticMarkup(await run());
    assert.match(html,/role="alert"/);assert.doesNotMatch(html,/<form|name="quantity"/);
    if(error.code==='42501') { assert.match(html,/conferir o estoque inicial/);assert.doesNotMatch(html,/migration/); }
    else assert.match(html,/0017_complete_inventory.sql/);
  }
});

test('action informa falha de RPC/schema sem sucesso nem revalidação',async()=>{
  for(const code of ['PGRST202','42883','42501']) {
    const {registerInventoryMovementAction:action}=loader({
      ...boundaries({rpc:async()=>({data:null,error:{code,message:'Falha de teste'}})}),
      'next/cache':{revalidatePath(){assert.fail('Falha de banco não pode revalidar como sucesso');}}
    })('src/app/(dashboard)/estoque/actions.ts');
    const result=await action({},form({model_id:model,movement_type:'entry',quantity:'10'}));
    assert.equal(result.success,undefined);
    assert.match(result.error,code==='42501'?/Não foi possível registrar/:/0017_complete_inventory.sql/);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
  }
});

test('formulário não chama a action no mount e troca abertura já registrada por ajuste após revalidação',()=>{
  let selectedType='opening_balance';
  const action=()=>assert.fail('Não deve executar action durante renderização');
  const load=loader({
    react:{useState:()=>[selectedType,value=>{selectedType=value;}],useActionState:()=>[{success:'Registrado'},action,false]},
    './actions':{registerInventoryMovementAction:action}
  });
  const {InventoryMovementForm:Form}=load('src/app/(dashboard)/estoque/inventory-movement-form.tsx');
  const before=Form({item:{id:model},initialType:'opening_balance',hasOpening:false});
  const after=Form({item:{id:model},initialType:'opening_balance',hasOpening:true});
  const select=element=>React.Children.toArray(element.props.children).find(child=>child.type==='label').props.children[1];
  assert.equal(before.props.action,action);assert.equal(select(before).props.value,'opening_balance');
  assert.equal(select(after).props.value,'adjustment');
  const html=renderToStaticMarkup(after);
  assert.doesNotMatch(html,/<option value="opening_balance"/);assert.match(html,/Motivo \(obrigatório\)/);
});

function registrationForm(save, inline) {
  const hooks = [];
  let cursor = 0;
  let pendingEffects = [];
  let focused = false;
  class Input {
    constructor(value) {
      this.value = value;
    }
  }
  const defaults = {
    category: inline?.category ?? 'screen_protector',
    model_name: inline?.name ?? '',
    default_price: '',
    initial_stock: '0',
    minimum_stock: '0',
    replenishment_extra: '0',
    unit_cost: '',
    is_active: 'on'
  };
  const controls = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, new Input(value)]));
  const form = {
    elements: { namedItem: (name) => controls[name] },
    reset() {
      for (const [name, value] of Object.entries(defaults)) controls[name].value = value;
    }
  };
  const formValues = () => Object.fromEntries(Object.entries(controls).map(([name, input]) => [name, input.value]));
  const load = loader({
    ...boundaries({}),
    './actions': { createProductModelTemplateAction: save },
    react: {
      ...React,
      useMemo: (compute) => compute(),
      useId: () => 'product-error',
      useActionState: (action, initial) => [initial, action, false],
      useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
        return [hooks[index], (value) => {
          hooks[index] = typeof value === 'function' ? value(hooks[index]) : value;
        }];
      },
      useRef(initial) {
        const index = cursor++;
        return hooks[index] ??= { current: initial };
      },
      useEffect(effect, [dependency]) {
        const index = cursor++;
        if (!Object.is(hooks[index], dependency)) pendingEffects.push(effect);
        hooks[index] = dependency;
      }
    }
  }, {
    FormData: class {
      constructor(element) {
        assert.equal(element, form);
        this.data = new Map(Object.entries(formValues()));
      }
      get(name) {
        return this.data.get(name);
      }
    },
    HTMLInputElement: Input
  });
  const { ProductModelTemplateManager } = load('src/app/(dashboard)/saidas/product-model-template-manager.tsx');
  const manager = ProductModelTemplateManager({ templates: [] });
  const create = React.Children.toArray(manager.props.children)[1].type;

  function find(element, predicate) {
    if (!React.isValidElement(element)) return;
    if (predicate(element)) return element;
    for (const child of React.Children.toArray(element.props.children)) {
      const match = find(child, predicate);
      if (match) return match;
    }
  }

  function render() {
    cursor = 0;
    const tree = create({ inline });
    const category = find(tree, (node) => node.type.name === 'CategorySelect');
    controls.category.value = category.props.value;
    find(tree, (node) => node.props.name === 'model_name').props.ref.current = {
      focus() { focused = true; }
    };
    for (const effect of pendingEffects) effect();
    pendingEffects = [];
    return tree;
  }

  return {
    fill(values) {
      const tree = render();
      for (const [name, value] of Object.entries(values)) controls[name].value = value;
      if (values.category) {
        find(tree, (node) => node.type.name === 'CategorySelect').props.onChange(values.category);
      }
      find(tree, (node) => node.type === 'form').props.onChange({ currentTarget: form });
    },
    locked(label) {
      return find(render(), (node) => node.type === 'label' && node.key?.endsWith(label))?.props.children[0].props.checked;
    },
    lock(label, checked) {
      const option = find(render(), (node) => node.type === 'label' && node.key?.endsWith(label));
      option.props.children[0].props.onChange({ target: { checked } });
    },
    unlockAll() {
      find(render(), (node) => node.type === 'button' && node.props.children === 'Destravar todos').props.onClick();
    },
    submit(value = 'next') {
      return find(render(), (node) => node.type === 'form').props.onSubmit({
        preventDefault() {},
        currentTarget: form,
        nativeEvent: { submitter: { getAttribute: () => value } }
      });
    },
    values() {
      render();
      return formValues();
    },
    message() {
      return find(render(), (node) => node.type.name === 'StateMessage').props.state;
    },
    focused: () => focused,
    defaults
  };
}

test('cadastro em sequência preserva os valores enviados dos campos selecionados', async () => {
  const submissions = [];
  const registration = registrationForm(async (_, data) => {
    submissions.push(Object.fromEntries(data.data));
    return { success: 'Modelo criado.' };
  });

  registration.fill({
    category: 'case', model_name: 'A05', default_price: '24,90',
    unit_cost: '4,50', minimum_stock: '3', replenishment_extra: '3', initial_stock: '2', is_active: ''
  });
  registration.lock('category', true);
  assert.equal(registration.locked('category'), true);
  registration.lock('default_price', true);
  registration.lock('initial_stock', true);
  registration.lock('replenishment_extra', true);
  registration.lock('minimum_stock', true);
  registration.lock('minimum_stock', false);
  await registration.submit();

  assert.equal(submissions[0].initial_stock, '2');
  assert.equal(submissions[0].unit_cost, '4,50');
  assert.equal(submissions[0].replenishment_extra, '3');
  assert.deepEqual(registration.values(), {
    ...registration.defaults, category: 'case', default_price: '24,90', initial_stock: '2', replenishment_extra: '3'
  });
  assert.equal(registration.focused(), true);

  registration.fill({ category: 'cable', model_name: 'A15', default_price: '17,90', replenishment_extra: '10' });
  assert.equal(registration.values().default_price, '17,90');
  await registration.submit();
  assert.equal(submissions[1].default_price, '17,90');
  assert.equal(registration.values().category, 'cable');
  assert.equal(registration.values().replenishment_extra, '10');
  assert.equal(registration.values().default_price, '17,90');

  registration.unlockAll();
  registration.fill({ model_name: 'A16' });
  await registration.submit();
  assert.deepEqual(registration.values(), registration.defaults);
  assert.equal(registrationForm(async () => ({})).locked('category'), false);
});

test('falha de validação ou de cadastro preserva todos os valores e bloqueia submissão concorrente', async () => {
  const { createProductModelTemplateSchema } = loader()('src/lib/validations/product.schema.ts');
  let finish;
  let calls = 0;
  const registration = registrationForm(async (_, data) => {
    calls++;
    if (!createProductModelTemplateSchema.safeParse({
      ...Object.fromEntries(data.data), is_active: true
    }).success) return { error: 'Informe um valor valido.' };
    if (calls === 3) throw new Error('Timeout');
    if (calls === 4) return {};
    return new Promise((resolve) => { finish = resolve; });
  });

  registration.fill({ model_name: 'A05', default_price: 'inválido', minimum_stock: '4', initial_stock: '2' });
  registration.lock('default_price', true);
  let previous = registration.values();
  await registration.submit();
  assert.deepEqual(registration.values(), previous);
  assert.equal(registration.message().error, 'Informe um valor valido.');

  registration.fill({ default_price: '24,90' });
  previous = registration.values();
  const pending = registration.submit();
  await registration.submit('create');
  assert.equal(calls, 2);
  finish({ error: 'Ja existe um modelo ativo com esse nome nesta categoria.' });
  await pending;
  assert.match(registration.message().error, /Ja existe/);
  assert.deepEqual(registration.values(), previous);
  assert.equal(registration.locked('default_price'), true);

  for (let attempt = 0; attempt < 2; attempt++) {
    await registration.submit();
    assert.match(registration.message().error, /Confira a lista de produtos/);
    assert.deepEqual(registration.values(), previous);
  }
});

test('criação comum mantém a categoria e edição mantém suas ações próprias', async () => {
  const registration = registrationForm(async () => ({ success: 'Modelo criado.' }));
  registration.fill({ category: 'case', model_name: 'A05', default_price: '25,00', initial_stock: '3' });
  await registration.submit('create');
  assert.deepEqual(registration.values(), { ...registration.defaults, category: 'case' });

  const { ProductModelTemplateManager } = loader(boundaries({}))('src/app/(dashboard)/saidas/product-model-template-manager.tsx');
  const html = renderToStaticMarkup(React.createElement(ProductModelTemplateManager, { templates: [item({ replenishment_extra: 7 })] }));
  assert.equal((html.match(/Travar campos/g) || []).length, 1);
  assert.equal((html.match(/name="initial_stock"/g) || []).length, 1);
  assert.match(html, /name="unit_cost"[^>]+value="4"/);
  assert.match(html, /name="replenishment_extra"[^>]+value="0"/);
  assert.match(html, /name="replenishment_extra"[^>]+value="7"/);
  assert.match(html, /Desativar/);
  assert.match(html, /Excluir/);
});

test('cadastro comum mantém POST progressivo e a sequência aguarda hidratação', () => {
  const route = '/saidas/modelos';
  const action = () => {};
  // Em produção o Next.js fornece a referência codificada da Server Action.
  action.bind = () => action;
  action.$$FORM_ACTION = () => ({
    name: '$ACTION_ID_create',
    method: 'POST',
    encType: 'multipart/form-data',
    action: route
  });
  const load = loader({
    ...boundaries({}),
    './actions': { createProductModelTemplateAction: action }
  });
  const { ProductModelTemplateManager } = load('src/app/(dashboard)/saidas/product-model-template-manager.tsx');
  const html = renderToStaticMarkup(React.createElement(ProductModelTemplateManager, { templates: [] }));
  const form = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0];
  assert.match(form, /action="\/saidas\/modelos"/);
  assert.match(form, /method="POST"/i);
  assert.match(form, /<button[^>]*type="submit" value="create"[^>]*>/);
  assert.match(form, /<button[^>]*disabled=""[^>]*value="next"[^>]*>/);
});

test('Server Actions validam e persistem reposição extra no cadastro e na edição', async () => {
  const writes = [];
  const filters = [];
  const query = {
    select() { return this; },
    eq(column, value) { filters.push([column, value]); return this; },
    is() { return this; },
    regexIMatch() { return this; },
    limit() { return this; },
    neq() { return this; },
    maybeSingle: async () => writes.at(-1)?.operation === 'update'
      ? { data: { id: model }, error: null }
      : { data: null, error: null },
    insert(values) {
      writes.push({ operation: 'insert', values });
      return this;
    },
    single: async () => ({ data: item(), error: null }),
    update(values) {
      writes.push({ operation: 'update', values });
      return this;
    }
  };
  const client = { from(table) { assert.equal(table, 'product_model_templates'); return query; } };
  const { createProductModelTemplateAction: create, updateProductModelTemplateAction: update } =
    loader(boundaries(client))('src/app/(dashboard)/saidas/actions.ts');
  const base = { category: 'case', model_name: 'A05', initial_stock: '5', minimum_stock: '5', organization_id: 'outra' };
  for (const replenishment_extra of ['-1', '1.5', '2147483648']) {
    const invalid = form({ ...base, replenishment_extra });
    assert.ok((await create({}, invalid)).error);
    assert.ok((await update(model, {}, invalid)).error);
  }
  assert.equal(writes.length, 0);
  for (const [fields, extra] of [[{}, 0], [{ replenishment_extra: '3' }, 3]]) {
    assert.equal((await create({}, form({ ...base, ...fields }))).createdProduct?.id, model);
    assert.equal(writes.at(-1).values.replenishment_extra, extra);
    assert.equal(writes.at(-1).values.organization_id, org);
    assert.equal(writes.at(-1).values.stock_quantity, 5);
  }
  filters.length = 0;
  assert.ok((await update(model, {}, form({ ...base, replenishment_extra: '10' }))).success);
  assert.equal(writes.at(-1).values.replenishment_extra, 10);
  assert.ok(!Object.hasOwn(writes.at(-1).values, 'stock_quantity'));
  assert.deepEqual(filters.slice(-2), [['id', model], ['organization_id', org]]);
});

test('reposição inclui ativos no mínimo e mantém sugestões positivas sem alterar o saldo', () => {
  const { getStockRestock, getInventorySummary } = loader()('src/lib/products/inventory.ts');
  for (const [stock_quantity, minimum_stock, replenishment_extra, is_active, expected] of [
    [6, 5, 0, true, []],
    [6, 5, 3, true, []],
    [5, 5, 0, true, [1]],
    [4, 5, 0, true, [1]],
    [0, 5, 0, true, [5]],
    [-2, 5, 0, true, [7]],
    [0, 0, 0, true, [1]],
    [0, 0, 3, true, [3]],
    [-2, 0, 0, true, [2]],
    [5, 5, 3, true, [8]],
    [2, 5, 3, true, [8]],
    [-2, 5, 3, true, [8]],
    [5, 5, 3, false, []],
    [0, 0, 0, false, []],
    [5, 5, 2147483647, true, [2147483652]]
  ]) {
    const product = Object.freeze(item({ stock_quantity, minimum_stock, replenishment_extra, is_active }));
    const rows = getStockRestock([product]);
    assert.deepEqual(rows.map((row) => row.suggested), expected);
    assert.ok(rows.every((row) => row.stock_quantity === stock_quantity));
    assert.equal(getInventorySummary([product]).needingRestock, expected.length);
  }
  assert.deepEqual(getStockRestock([item()]).map((row) => row.suggested), [2]);
});


const outflowDir = 'src/app/(dashboard)/saidas';

test('busca da saída filtra organização, ativos e excluídos antes de limitar os resultados', async () => {
  const products = [
    item({ organization_id: org, category: 'screen_protector', model_name: 'Galaxy A17' }),
    item({ organization_id: org, model_name: 'Case [Slim]+*' }),
    item({ organization_id: 'another', model_name: 'Galaxy A17' }),
    item({ organization_id: org, model_name: 'Galaxy A17', is_active: false }),
    item({ organization_id: org, model_name: 'Galaxy A17', deleted_at: '2026-12-03' }),
    ...Array.from({ length: 24 }, (_, i) => item({ id: 'many-' + i, organization_id: org, model_name: 'Lote ' + i }))
  ];
  let failure;
  let reads = 0;
  const client = { from(table) {
    assert.equal(table, 'product_model_templates');
    reads++;
    let rows = products;
    let maxRows;
    return {
      select(columns) { assert.doesNotMatch(columns, /organization_id|unit_cost|created_by/); return this; },
      eq(column, value) { rows = rows.filter((row) => row[column] === value); return this; },
      is(column, value) { rows = rows.filter((row) => (row[column] ?? null) === value); return this; },
      regexIMatch(column, pattern) { rows = rows.filter((row) => new RegExp(pattern, 'i').test(row[column])); return this; },
      order() { return this; },
      limit(count) { assert.equal(count, 21); maxRows = count; return this; },
      returns: async () => failure ? { data: null, error: { code: failure } } : { data: rows.slice(0, maxRows), error: null },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null })
    };
  } };
  const { searchOutflowProducts: search, getInitialOutflowProduct: initial } =
    loader(boundaries(client))(outflowDir + '/actions.ts');
  assert.deepEqual((await search('  pelicula Galaxy A17 ')).products.map((row) => row.model_name), ['Galaxy A17']);
  assert.deepEqual((await search('Case [Slim]+*')).products.map((row) => row.model_name), ['Case [Slim]+*']);
  assert.deepEqual(await search('Inexistente'), { products: [], hasMore: false });
  const limited = await search('Lote');
  assert.equal(limited.products.length, 20);
  assert.equal(limited.hasMore, true);
  const validReads = reads;
  assert.equal(await initial('identificador inválido'), null);
  assert.match((await search(' ')).error, /pesquisar/);
  assert.equal(reads, validReads);
  assert.equal((await initial(model))?.id, model);
  failure = 'TEST_FAILURE';
  assert.deepEqual(await search('Galaxy'), { error: 'Não foi possível concluir a pesquisa. Tente novamente.' });
});

test('busca e cadastro na saída interrompem acesso sem sessão ou organização autorizada', async () => {
  for (const signedIn of [false, true]) {
    const mocks = boundaries({});
    mocks['@/lib/auth/queries'] = { getCurrentUser: async () => signedIn ? { id: model } : null };
    mocks['@/lib/organization/queries'] = { getCurrentOrganization: async () => null };
    mocks['@/lib/supabase/server'] = { createClient: () => assert.fail('Consultou o catálogo sem autorização') };
    const { searchOutflowProducts: search, createProductModelTemplateAction: create } = loader(mocks)(outflowDir + '/actions.ts');
    assert.ok((await search('A05')).error);
    assert.ok((await create({}, form({ model_name: 'A05', category: 'case' }))).error);
  }
});

test('conflito de unicidade concorrente devolve produto ativo da mesma organização', async () => {
  for (const foundBeforeInsert of [true, false]) {
    const product = item();
    let reads = 0;
    let inserts = 0;
    let scoped = false;
    const query = {
      select() { return this; },
      eq(column, value) { if (column === 'organization_id') { assert.equal(value, org); scoped = true; } return this; },
      is() { return this; },
      regexIMatch(column, pattern) { assert.equal(column, 'model_name'); assert.equal(pattern, '^A05$'); return this; },
      limit() { return this; },
      async maybeSingle() {
        assert.ok(scoped);
        scoped = false;
        reads++;
        return { data: foundBeforeInsert || inserts ? product : null, error: null };
      },
      insert(values) { assert.equal(values.organization_id, org); inserts++; return this; },
      single: async () => ({ data: null, error: { code: '23505' } })
    };
    const load = loader(boundaries({ from(table) { assert.equal(table, 'product_model_templates'); return query; } }));
    const { createProductModelTemplateAction: create } = load(outflowDir + '/actions.ts');
    const result = await create({}, form({ model_name: 'A05', category: 'case', minimum_stock: '7', is_active: 'on' }));
    assert.match(result.error, /Ja existe/);
    assert.equal(result.fieldError, 'model_name');
    assert.deepEqual(result.duplicateProduct, product);
    assert.equal(result.values.minimum_stock, '7');
    assert.equal(result.createdProduct, undefined);
    assert.equal(inserts, foundBeforeInsert ? 0 : 1);
    assert.equal(reads, foundBeforeInsert ? 1 : 2);
  }
});

test('cadastro lateral mantém o rascunho em falha e só seleciona após confirmação única', async () => {
  let count = 0;
  let finish;
  const selected = [];
  const pending = [];
  const inline = {
    name: 'Película Galaxy A17',
    category: 'screen_protector',
    onSelect: (product, created) => selected.push([product, created]),
    onSavingChange: (saving) => pending.push(saving)
  };
  const registration = registrationForm(async (_, data) => {
    count++;
    assert.equal(data.get('model_name'), inline.name);
    assert.equal(data.get('minimum_stock'), '5');
    assert.equal(data.get('replenishment_extra'), '3');
    if (count === 1) throw new Error('Falha de rede');
    return new Promise((resolve) => { finish = resolve; });
  }, inline);

  registration.fill({ minimum_stock: '5', replenishment_extra: '3', initial_stock: '2' });
  const before = registration.values();
  await registration.submit('create');
  assert.match(registration.message().error, /Não foi possível confirmar/);
  assert.deepEqual(registration.values(), before);
  assert.deepEqual(selected, []);

  const saving = registration.submit('create');
  await registration.submit('create');
  assert.equal(count, 2);
  assert.deepEqual(selected, []);
  const product = item({ model_name: inline.name, stock_quantity: 2 });
  finish({ success: 'Modelo criado.', createdProduct: product });
  await saving;
  assert.deepEqual(selected, [[product, true]]);
  assert.deepEqual(pending, [true, false, true, false]);
});

function findElement(element, predicate) {
  if (!React.isValidElement(element)) return;
  if (predicate(element)) return element;
  for (const child of React.Children.toArray(element.props.children)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
}

function clientHarness(overrides, browserGlobals = {}) {
  const hooks = [];
  let cursor = 0;
  let effects = [];
  const load = loader({
    ...boundaries({}),
    ...overrides,
    react: {
      ...React,
      useActionState: (action, initial) => [initial, action, false],
      useId: () => 'test-id',
      useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
      useRef(initial) { return hooks[cursor++] ??= { current: initial }; },
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
        return [hooks[index], (next) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
      },
      useEffect(effect, deps) {
        const index = cursor++;
        const previous = hooks[index];
        if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          hooks[index] = { deps, cleanup: effect() };
        });
      }
    }
  }, browserGlobals);
  return {
    load,
    reset() { hooks.length = 0; effects = []; },
    render(Component, props, attach) {
      cursor = 0;
      const tree = Component(props);
      attach?.(tree);
      const callbacks = effects;
      effects = [];
      callbacks.forEach((callback) => callback());
      return tree;
    }
  };
}

test('picker distingue espera, lista vazia e falha e ignora resposta de busca antiga', async () => {
  const timers = new Map();
  const requests = new Map();
  let timerId = 0;
  const harness = clientHarness({
    './actions': {
      searchOutflowProducts: (name) => new Promise((resolve, reject) => requests.set(name, { resolve, reject }))
    }
  }, { window: {
    setTimeout(callback, delay) { assert.equal(delay, 300); timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  } });
  const { OutflowProductPicker } = harness.load(outflowDir + '/outflow-product-picker.tsx');
  const picked = [];
  const requested = [];
  const options = { onSelect: (product) => picked.push(product), onCreate: (name) => requested.push(name) };
  const view = (query) => harness.render(OutflowProductPicker, { ...options, query, selected: null });
  const add = (tree) => findElement(tree, (node) => node.props['aria-haspopup'] === 'dialog');
  const status = (tree, role) => findElement(tree, (node) => node.props.role === role)?.props.children;
  const start = () => {
    const [id, callback] = [...timers.entries()].at(-1);
    timers.delete(id);
    return callback();
  };

  assert.equal(add(view('Primeiro')), undefined);
  const stale = start();
  assert.equal(status(view('Segundo'), 'status'), 'Pesquisando produtos…');
  const current = start();
  requests.get('Segundo').reject(new Error('Falha de rede'));
  await current;
  requests.get('Primeiro').resolve({ products: [], hasMore: false });
  await stale;
  assert.match(status(view('Segundo'), 'alert'), /Não foi possível concluir/);
  assert.equal(add(view('Segundo')), undefined);

  assert.equal(add(view('Novo modelo')), undefined);
  const empty = start();
  requests.get('Novo modelo').resolve({ products: [], hasMore: false });
  await empty;
  const emptyState = view('Novo modelo');
  assert.equal(status(emptyState, 'status'), 'Nenhum produto encontrado.');
  add(emptyState).props.onClick();
  assert.deepEqual(requested, ['Novo modelo']);

  view('A05');
  const result = start();
  const product = item();
  requests.get('A05').resolve({ products: [product], hasMore: false });
  await result;
  const exact = view('A05');
  const row = findElement(exact, (node) => node.type === 'button' && node.props['aria-pressed'] === false);
  add(exact).props.onClick();
  row.props.onClick();
  assert.deepEqual(picked, [product]);

  view('A05s');
  const otherResult = start();
  requests.get('A05s').resolve({ products: [], hasMore: false });
  await otherResult;
  view('A05');
  const partialResult = start();
  requests.get('A05').resolve({ products: [item({ model_name: 'A05s' })], hasMore: false });
  await partialResult;
  const partial = view('A05');
  assert.ok(findElement(partial, (node) => node.type === 'button' && node.props['aria-pressed'] === false));
  add(partial).props.onClick();
  assert.deepEqual(requested, ['Novo modelo', 'A05', 'A05']);
});

test('seleção do cadastro preserva o formulário da saída e cancelar só fecha o painel', () => {
  const harness = clientHarness({
    './actions': { createProductOutflowAction: () => assert.fail('Registrou saída sem confirmação') }
  });
  const { ProductOutflowForm } = harness.load(outflowDir + '/product-outflow-form.tsx');
  const props = { today: '2026-12-03' };
  const view = () => harness.render(ProductOutflowForm, props);
  const field = (tree, name) => findElement(tree, (node) => node.props.name === name);
  const picker = (tree) => findElement(tree, (node) => node.type.name === 'OutflowProductPicker');
  const drawer = (tree) => findElement(tree, (node) => node.type.name === 'OutflowProductDrawer');
  let tree = view();
  field(tree, 'quantity').props.onChange({ target: { value: '2' } });
  field(tree, 'unit_price').props.onChange({ target: { value: '24,90' } });
  picker(view()).props.onCreate('Película Galaxy A17');
  tree = view();
  const saleForm = findElement(tree, (node) => node.type === 'form');
  const panel = drawer(tree);
  assert.equal(panel.props.name, 'Película Galaxy A17');
  assert.equal(panel.props.category, 'screen_protector');
  assert.equal(drawer(saleForm), undefined);
  assert.equal(picker(saleForm), undefined);
  assert.equal(field(saleForm, 'model_template_id').props.type, 'hidden');
  panel.props.onClose();
  tree = view();
  assert.equal(drawer(tree), undefined);
  assert.equal(field(tree, 'model_template_id').props.value, '');

  picker(tree).props.onCreate('A05');
  drawer(view()).props.onSelect(item(), true);
  tree = view();
  assert.equal(drawer(tree), undefined);
  assert.equal(field(tree, 'model_template_id').props.value, model);
  assert.equal(field(tree, 'quantity').props.value, '2');
  assert.equal(field(tree, 'unit_price').props.value, '24,90');
  assert.equal(findElement(tree, node => node.type.name === 'CustomerPicker').props.initialCustomer, null);
  assert.equal(field(tree, 'sold_at').props.defaultValue, props.today);
  assert.equal(field(tree, 'notes').props.defaultValue, '');
  assert.equal(findElement(tree, (node) => node.props.children === 'Produto cadastrado e selecionado.').props.role, 'status');
});


test('recebimento revisa quantidades e seleção e reenvia somente a mesma operação', async () => {
  const calls = [];
  let refreshes = 0;
  const lookups = [];
  const checks = [];
  const stored = new Map();
  const owner = org + ':' + model;
  const browser = {
    window: { localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key)
    }, dispatchEvent() {} },
    navigator: { locks: { request: async (_, callback) => callback() } }
  };
  const makeHarness = () => clientHarness({
    'next/navigation': { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    './receive-replenishment': {
      getReplenishmentReceiptNames: async (lookupOwner, ids) => {
        lookups.push([lookupOwner, ids]);
        return lookups.length < 4 ? {} : { [model]: 'Modelo recuperado' };
      },
      checkReplenishmentReceipt: async input => {
        checks.push(input);
        if (typeof input.scope.search !== "string") return { error: "Dados do lote inválidos" };
        return { retry: true, error: "Lote ainda sem registro" };
      },
      receiveReplenishment: async (input) => {
      calls.push(input);
      return calls.length === 1 ? { retry: true, error: 'Resultado não confirmado' } : { success: 'Registrado' };
    } }
  }, browser);
  let harness = makeHarness();
  const receiptPath = 'src/app/(dashboard)/estoque/reposicao/replenishment-receipt.tsx';
  let { ReplenishmentReceipt } = harness.load(receiptPath);
  const rows = [item({ suggested: 2, replenishment_extra: 0 }), item({
    id: '20000000-0000-4000-8000-000000000002', model_name: 'A06', suggested: 2, replenishment_extra: 0
  })];
  const scope = { category: 'case', supplierId: '', withoutSupplier: true, search: '' };
  const dialog = { showModal() { this.open = true; }, close() { this.open = false; }, open: false };
  const render = (products = rows) => harness.render(ReplenishmentReceipt,
    { rows: products, totalRows: products.length, owner, scope, label: 'Case · Sem fornecedor' },
    (tree) => { findElement(tree, (node) => node.type === 'dialog').props.ref.current = dialog; });
  const button = (tree, text) => findElement(tree, (node) => node.type === 'button' && node.props.children === text);
  assert.equal(button(render([]), 'Confirmar reposição').props.disabled, true);
  button(render(), 'Confirmar reposição').props.onClick();
  assert.equal(dialog.open, true);
  assert.equal(calls.length, 0);
  button(render(), 'Cancelar').props.onClick();
  assert.equal(dialog.open, false);
  assert.equal(calls.length, 0);
  button(render(), 'Confirmar reposição').props.onClick();
  const inputs = () => {
    const fields = [];
    findElement(render(), (node) => {
      if (node.type === 'input' && node.props.type === 'number') fields.push(node);
      return false;
    });
    return fields;
  };
  const setAmount = (index, value) => inputs()[index].props.onChange({ target: { value } });
  const confirmButton = () => findElement(render(), (node) =>
    node.type === 'button' && typeof node.props.children === 'string' && node.props.children.startsWith('Confirmar recebimento'));
  const rowAction = (label, index) => {
    const buttons = [];
    findElement(render(), (node) => {
      if (node.type === 'button' && Array.isArray(node.props.children) && node.props.children[0] === label) buttons.push(node);
      return false;
    });
    buttons[index].props.onClick();
  };
  assert.deepEqual(inputs().map(field => field.props.value), ['2', '2']);
  for (const invalid of ['-1', '1.5', '3', '', '2147483648']) {
    setAmount(0, invalid);
    assert.equal(inputs()[0].props['aria-invalid'], true);
    assert.equal(confirmButton().props.disabled, true);
  }
  rowAction('Não chegou', 0);
  rowAction('Não chegou', 1);
  assert.equal(confirmButton().props.disabled, true);
  rowAction('Restaurar previsto', 0);
  assert.equal(inputs()[0].props.value, '2');
  setAmount(0, '1');
  const cancelEvent = findElement(render(), node => node.type === 'dialog').props.onCancel;
  cancelEvent({ preventDefault() {} });
  assert.equal(dialog.open, false);
  assert.equal(calls.length, 0);
  button(render(), 'Confirmar reposição').props.onClick();
  setAmount(0, '1');
  rowAction('Não chegou', 1);
  assert.equal(confirmButton().props.children, 'Confirmar recebimento — 1 unidade');
  const summary = findElement(render(), node => node.props['aria-live'] === 'polite');
  const content = JSON.stringify(summary);
  assert.match(content, /Integrais: ",0/);
  assert.match(content, /Parciais: ",1/);
  assert.match(content, /Não recebidos: ",1/);
  const click = confirmButton().props.onClick;
  await Promise.all([click(), click()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].items.length, 1);
  assert.equal(calls[0].items[0].quantity, 1);
  assert.deepEqual(calls[0].scope, scope);
  assert.equal(stored.size, 1);
  harness = makeHarness();
  ({ ReplenishmentReceipt } = harness.load(receiptPath));
  button(render([]), 'Retomar recebimento pendente').props.onClick();
  const labels = () => {
    const fieldset = findElement(render([]), node => node.type === 'fieldset');
    return JSON.stringify(fieldset);
  };
  assert.match(labels(), /A05/);
  assert.equal(lookups.length, 0);
  assert.equal('names' in calls[0], false);
  button(render([]), 'Fechar').props.onClick();

  // A pending operation saved by 0022 has no display names.
  const [storedKey, storedValue] = [...stored][0];
  const legacy = JSON.parse(storedValue);
  delete legacy.names;
  stored.set(storedKey, JSON.stringify(legacy));
  button(render([]), 'Retomar recebimento pendente').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lookups, [[owner, [model]]]);
  const blocked = button(render([]), "Reenviar o mesmo lote");
  assert.equal(blocked.props.disabled, true);
  await blocked.props.onClick();
  await button(render([]), "Consultar registro do lote").props.onClick();
  assert.deepEqual(checks, [calls[0]]);
  assert.equal(calls.length, 1);
  assert.equal(stored.size, 1);
  button(render([]), 'Fechar').props.onClick();
  stored.set(storedKey, JSON.stringify({ ...legacy, scope: { ...legacy.scope, search: null } }));
  button(render([]), 'Retomar recebimento pendente').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  await button(render([]), 'Consultar registro do lote').props.onClick();
  assert.equal(stored.size, 1);
  assert.equal(button(render([]), 'Reenviar o mesmo lote').props.disabled, true);
  assert.equal(calls.length, 1);
  button(render([]), 'Fechar').props.onClick();

  stored.set(storedKey, JSON.stringify(legacy));
  button(render([]), 'Retomar recebimento pendente').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  await button(render([]), "Tentar carregar nomes").props.onClick();
  assert.match(labels(), /Modelo recuperado/);
  await button(render([]), 'Reenviar o mesmo lote').props.onClick();
  assert.equal(stored.size, 0);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(dialog.open, false);
  assert.equal(refreshes, 1);
});


test('recebimento envia o termo com o mesmo trim do filtro e confere conta e organização', async () => {
  const calls = [];
  const load = loader(boundaries({ rpc: async (...args) => {
    calls.push(args);
    return { data: { products: 1, units: 1 }, error: null };
  } }));
  const { receiveReplenishment } = load('src/app/(dashboard)/estoque/reposicao/receive-replenishment.ts');
  const input = {
    operationId: model, owner: org + ':' + model,
    scope: { category: 'case', supplierId: '', withoutSupplier: false, search: '\u00a0A05\u00a0' },
    items: [{ id: model, quantity: 1, stock: 5, minimum: 5, extra: 0, category: 'case', updated_at: null }]
  };
  assert.equal((await receiveReplenishment({ ...input, owner: 'outra' })).retry, true);
  assert.equal(calls.length, 0);
  assert.ok((await receiveReplenishment(input)).success);
  assert.equal(calls[0][1].p_search, 'A05');
});

test('busca no recebimento filtra a exibição e mantém as quantidades e o envio do lote inteiro', async () => {
  const calls = [];
  const storage = new Map();
  let writes = 0;
  let focus = 0;
  const harness = clientHarness({
    'next/navigation': { useRouter: () => ({ refresh() {} }) },
    './receive-replenishment': { receiveReplenishment: async (input) => {
      calls.push(input);
      return { success: 'Registrado' };
    } }
  }, {
    window: { localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) { writes++; storage.set(key, value); },
      removeItem: key => storage.delete(key)
    }, dispatchEvent() {} },
    navigator: { locks: { request: (_, callback) => callback() } }
  });
  const { ReplenishmentReceipt } = harness.load('src/app/(dashboard)/estoque/reposicao/replenishment-receipt.tsx');
  const second = '20000000-0000-4000-8000-000000000002';
  const third = '20000000-0000-4000-8000-000000000003';
  const rows = [
    item({ model_name: 'Película A05', suggested: 8, category: 'screen_protector' }),
    item({ id: second, model_name: 'Película A15', suggested: 6, category: 'screen_protector' }),
    item({ id: third, model_name: 'iPhone 13', suggested: 5, category: 'screen_protector' })
  ];
  const scope = { category: 'screen_protector', supplierId: model, withoutSupplier: false, search: 'Película' };
  const dialog = { showModal() {}, close() {} };
  const searchField = tree => findElement(tree, node => node.type === 'input' && node.props.type === 'search');
  const render = (products = rows) => harness.render(ReplenishmentReceipt,
    { rows: products, totalRows: products.length, owner: org + ':' + model, scope, label: 'Película · Fornecedor' },
    tree => {
      findElement(tree, node => node.type === 'dialog').props.ref.current = dialog;
      if (searchField(tree)) searchField(tree).props.ref.current = { focus() { focus++; } };
    });
  const button = (tree, label) => findElement(tree, node => node.type === 'button' && node.props.children === label);
  const fields = (tree = render()) => {
    const values = [];
    findElement(tree, node => {
      if (node.type === 'input' && node.props.type === 'number') values.push(node);
      return false;
    });
    return values;
  };
  const search = value => searchField(render()).props.onChange({ target: { value } });
  const setAmount = (field, value) => field.props.onChange({ target: { value } });
  const summary = () => JSON.stringify(findElement(render(), node => node.props['aria-live'] === 'polite'));
  const open = () => button(render(), 'Confirmar reposição').props.onClick();
  open();
  assert.equal(searchField(render()).props.placeholder, 'Pesquisar produto ou modelo...');
  search('  pELICuLA   a0 ');
  assert.equal(fields().length, 1);
  setAmount(fields()[0], '0');
  search('A15');
  setAmount(fields()[0], '4');
  search('pelicula');
  assert.equal(fields().length, 3);
  search('IPHONE');
  assert.equal(fields()[0].props.value, '5');
  assert.match(summary(), /Produtos previstos: ",3/);
  assert.match(summary(), /A receber: ",2/);
  assert.match(summary(), /Parciais: ",1/);
  assert.match(summary(), /Unidades previstas: ",19/);
  assert.match(summary(), /Recebidas: ",9/);
  const count = findElement(render(), node => node.props.role === 'status' && node.props.id === searchField(render()).props['aria-describedby']);
  assert.deepEqual(count.props.children, ['Exibindo ', 1, ' de ', 3, ' produtos']);

  search('modelo fora do lote');
  assert.equal(fields().length, 0);
  assert.ok(findElement(render(), node => node.props.children === 'Nenhum produto encontrado nesta reposição.'));
  button(render(), 'Limpar pesquisa').props.onClick();
  assert.equal(focus, 1);
  assert.deepEqual(fields(render(rows.toReversed())).map(field => field.props.value), ['0', '4', '5']);
  button(render(), 'Cancelar').props.onClick();
  assert.equal(writes, 0);
  assert.equal(calls.length, 0);

  open();
  search('a05');
  setAmount(fields()[0], '0');
  search('iphone');
  setAmount(fields()[0], '-1');
  search('a15');
  setAmount(fields()[0], '4');
  assert.equal(button(render(), 'Confirmar recebimento — 4 unidades').props.disabled, true);
  search('iphone');
  setAmount(fields()[0], '5');
  search('a15');
  await button(render(), 'Confirmar recebimento — 9 unidades').props.onClick();
  assert.equal(calls.length, 1);
  assert.equal(writes, 1);
  assert.deepEqual(calls[0].scope, scope);
  assert.deepEqual(calls[0].items.map(({ id, quantity }) => [id, quantity]), [[second, 4], [third, 5]]);

  const largeBatch = Array.from({ length: 100 }, (_, index) => item({
    id: `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    model_name: `Modelo ${index}`, suggested: 1, category: 'screen_protector'
  }));
  button(render(largeBatch), 'Confirmar reposição').props.onClick();
  assert.equal(fields(render(largeBatch)).length, 100);
  search('modelo 99');
  assert.equal(fields(render(largeBatch)).length, 1);
  assert.equal(calls.length, 1);
  assert.equal(writes, 1);
});

test('data civil das saídas mantém o dia em UTC e fusos positivos e negativos', () => {
  const load = loader(boundaries({}));
  const { ProductOutflowTable } = load('src/app/(dashboard)/saidas/product-outflow-table.tsx');
  const { createProductOutflowSchema, outflowReportFilterSchema } = load('src/lib/validations/product.schema.ts');
  const dates = ['2026-12-07','2027-01-01','2026-12-31','2027-02-28','2028-02-29'];
  const expected = ['07/12/2026','01/01/2027','31/12/2026','28/02/2027','29/02/2028'];
  const oldTZ = process.env.TZ;
  try {
    for (const tz of ['UTC','America/Fortaleza','America/Los_Angeles','Pacific/Auckland']) {
      process.env.TZ = tz;
      for (let i=0;i<dates.length;i++) {
        const data={category:'case',model_template_id:model,quantity:'2',unit_price:'15',sold_at:dates[i]};
        assert.equal(createProductOutflowSchema.parse(data).sold_at,dates[i]);
        const html=renderToStaticMarkup(React.createElement(ProductOutflowTable,{outflows:[{...data,id:model,total_price:30}]}));
        assert.equal(html.split(expected[i]).length - 1,2,tz);
      }
      assert.equal(createProductOutflowSchema.safeParse({category:'case',model_template_id:model,quantity:'2',unit_price:'15',sold_at:'2027-02-29'}).success,false);
      assert.equal(outflowReportFilterSchema.safeParse({start:'2027-02-29'}).success,false);
      assert.deepEqual(outflowReportFilterSchema.parse({start:'2026-12-07',end:'2026-12-07'}).start,'2026-12-07');
    }
  } finally {
    if (oldTZ === undefined) delete process.env.TZ;
    else process.env.TZ = oldTZ;
  }
});

test('seletor de clientes ignora resposta antiga, seleciona, troca e remove vínculo', async () => {
  const timers = new Map(), requests = new Map();
  let sequence = 0;
  const harness = clientHarness({
    '@/app/(dashboard)/clientes/actions': {
      searchCustomersForPicker: (term, page) => new Promise((resolve, reject) => requests.set(term + page, { resolve, reject }))
    }
  }, { window: {
    setTimeout(run, delay) { assert.equal(delay, 300); timers.set(++sequence, run); return sequence; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(run) { run(); }
  } });
  const { CustomerPicker } = harness.load('src/components/customer-picker.tsx');
  const view = () => harness.render(CustomerPicker, {});
  const find = (tree, predicate) => findElement(tree, predicate);
  const input = tree => find(tree, node => node.type === 'input' && node.props.type === 'search');
  const hidden = tree => find(tree, node => node.props.name === 'customer_id');
  const button = (tree, label) => find(tree, node => node.type === 'button' && node.props.children === label);
  const start = () => {
    const [id, run] = [...timers.entries()].at(-1);
    timers.delete(id);
    return run();
  };
  const type = value => input(view()).props.onChange({ target: { value } });
  assert.ok(input(view()).props.form);
  type('Primeiro');
  view();
  const stale = start();
  type('Maria');
  const pending = view();
  assert.equal(find(pending, node => node.props.role === 'status').props.children, 'Buscando clientes…');
  const current = start();
  requests.get('Maria0').reject(new Error('rede'));
  await current;
  requests.get('Primeiro0').resolve({ customers: [], hasMore: false });
  await stale;
  assert.match(find(view(), node => node.props.role === 'alert').props.children[0], /Falha na consulta/);
  button(view(), 'Tentar novamente').props.onClick();
  view();
  const retry = start();
  const first = { id: 'first', name: 'Maria', phone: null };
  requests.get('Maria0').resolve({ customers: [first], hasMore: true });
  await retry;
  button(view(), 'Próxima').props.onClick();
  view();
  const next = start();
  requests.get('Maria1').resolve({ customers: [first], hasMore: false });
  await next;
  find(view(), node => node.type.name === 'CustomerChoice').props.onChoose();
  assert.equal(hidden(view()).props.value, 'first');
  assert.equal(input(view()), undefined);
  button(view(), 'Alterar cliente').props.onClick();
  assert.ok(input(view()));
  assert.equal(hidden(view()).props.value, 'first');
  button(view(), 'Remover seleção').props.onClick();
  assert.equal(hidden(view()).props.value, '');
});

test('saída grava o cliente ativo da sessão, aceita ausência e rejeita vínculo forjado', async () => {
  const target = '30000000-0000-4000-8000-000000000001';
  const input = { category: 'case', custom_model_name: 'A05', quantity: '2', unit_price: '24,90', sold_at: '2026-12-08', notes: 'Balcão' };
  for (const scenario of ['own', 'none', 'foreign', 'archived']) {
    const filters = [], writes = [];
    const query = {
      select() { return this; },
      eq(...args) { filters.push(args); return this; },
      is(...args) { filters.push(args); return this; },
      maybeSingle: async () => ({ data: scenario === 'own' ? { id: target } : null, error: null })
    };
    const client = { from(table) {
      if (table === 'customers') return query;
      assert.equal(table, 'product_outflows');
      return { insert: async row => { writes.push(row); return { error: null }; } };
    } };
    const { createProductOutflowAction } = loader({ ...boundaries(client), 'next/navigation': {
      redirect: url => { throw new Error('REDIRECT:' + url); }
    } })('src/app/(dashboard)/saidas/actions.ts');
    const run = () => createProductOutflowAction({}, form({ ...input, organization_id: 'forged',
      customer_id: scenario === 'none' ? '' : target }));
    if (scenario === 'foreign' || scenario === 'archived') {
      const response = await run();
      assert.match(response.error, /Cliente nao encontrado/);
      assert.equal(response.values.unit_price, '24,90');
      assert.equal(writes.length, 0);
    } else {
      await assert.rejects(run, /REDIRECT:\/saidas/);
      assert.equal(writes.length, 1);
      const { customer_id, organization_id, quantity, unit_price, sold_at, notes } = writes[0];
      assert.deepEqual([customer_id, organization_id, quantity, unit_price, sold_at, notes],
        [scenario === 'own' ? target : null, org, 2, 24.9, input.sold_at, input.notes]);
    }
    assert.deepEqual(filters, scenario === 'none' ? [] :
      [['id', target], ['organization_id', org], ['deleted_at', null]]);
  }
});

test('cadastro de cliente descarta duplicata anterior e bloqueia escolha manual durante gravação', async () => {
  let finish;
  let submissions = 0;
  const previous = { id: 'old', name: 'Cliente anterior', phone: '11999990000' };
  const saved = { id: 'new', name: 'Cliente novo', phone: '11999991111' };
  const selected = [];
  const harness = clientHarness({
    'react-dom': { createPortal: value => value },
    '@/app/(dashboard)/clientes/actions': {
      createCustomerFromPicker() {
        if (++submissions < 3) return Promise.resolve({ duplicate: previous, error: 'Já existe' });
        return new Promise(resolve => { finish = resolve; });
      }
    }
  }, { document: { body: {} }, FormData: class {} });
  const { CustomerPicker } = harness.load('src/components/customer-picker.tsx');
  const find = (tree, predicate) => findElement(tree, predicate);
  const picker = () => harness.render(CustomerPicker, {});
  find(picker(), node => node.props.children === 'Novo cliente' && node.type === 'button')
    .props.onClick({ currentTarget: {} });
  const Dialog = find(picker(), node => node.type.name === 'QuickCustomerDialog').type;
  harness.reset();
  const view = () => harness.render(Dialog, { initialName: '', onClose() {}, onChoose: customer => selected.push(customer) });
  const duplicate = () => find(view(), node => node.type.name === 'CustomerChoice');
  const submit = () => find(view(), node => node.type === 'form').props.onSubmit({
    preventDefault() {}, stopPropagation() {}, currentTarget: {}
  });
  await submit();
  assert.equal(duplicate().props.customer, previous);
  find(view(), node => node.props.name === 'phone').props.onChange();
  assert.equal(duplicate(), undefined);

  await submit();
  const staleChoice = duplicate().props.onChoose;
  const inFlight = submit();
  assert.equal(duplicate(), undefined);
  staleChoice();
  await submit();
  assert.equal(submissions, 3);
  assert.deepEqual(selected, []);

  finish({ customer: saved });
  await inFlight;
  assert.deepEqual(selected, [saved]);
});

test('venda de celular chama RPC idempotente com custo exato e aceita custo vazio ou zero', async () => {
  const { parsePhoneMoney } = loader()('src/lib/products/format.ts');
  assert.equal(parsePhoneMoney('1.250,75'), '1250.75');
  assert.equal(parsePhoneMoney('920.50'), '920.50');
  for (const value of ['1,001', '-1', '1e3', '1.2,00', 'Infinity']) assert.equal(parsePhoneMoney(value), null);
  const rpc = [];
  const { createProductOutflowAction } = loader({ ...boundaries({
    rpc: async (name, args) => { rpc.push([name, args]); return { error: null }; }
  }), 'next/navigation': { redirect(url) { throw new Error('REDIRECT:' + url); } } })(outflowDir + '/actions.ts');
  const sale = { category: 'cell_phone', request_id: model, custom_model_name: 'Galaxy A15',
    unit_price: '1.200,00', quantity: '1', sold_at: '2026-12-09' };
  for (const acquisition_unit_cost of ['850,25', '0', '']) {
    await assert.rejects(createProductOutflowAction({}, form({ ...sale, acquisition_unit_cost })), /REDIRECT:\/saidas/);
  }
  assert.deepEqual(rpc.map(([name, args]) => [name, args.p_request_id, args.p_unit_price, args.p_acquisition_cost]), [
    ['register_phone_sale', model, '1200.00', '850.25'],
    ['register_phone_sale', model, '1200.00', '0.00'],
    ['register_phone_sale', model, '1200.00', null]
  ]);
  for (const extra of [{ quantity: '2' }, { acquisition_unit_cost: '1,999' }, { request_id: '' }]) {
    assert.ok((await createProductOutflowAction({}, form({ ...sale, ...extra }))).error);
  }
  assert.equal(rpc.length, 3);
});

test('celulares entram na reposição somente com estoque e adesão explícita', () => {
  const { getStockRestock } = loader()('src/lib/products/inventory.ts');
  const phone = { ...item(), category: 'cell_phone', stock_quantity: 0 };
  assert.equal(getStockRestock([phone]).length, 0);
  assert.equal(getStockRestock([{ ...phone, phone_stock_controlled: true }]).length, 0);
  assert.equal(getStockRestock([{ ...phone, phone_stock_controlled: true, phone_replenishment_enabled: true }]).length, 1);
  assert.equal(getStockRestock([item()]).length, 1);
});

test('formulário de celular exibe custo e modo de estoque e limita a quantidade a uma unidade', () => {
  const harness = clientHarness({});
  const { ProductOutflowForm } = harness.load(outflowDir + '/product-outflow-form.tsx');
  const phone = item({ category: 'cell_phone', default_price: '1200.00', phone_stock_controlled: true });
  const html = renderToStaticMarkup(harness.render(ProductOutflowForm, {
    initialTemplate: phone, requestId: model, today: '2026-12-09'
  }));
  assert.match(html, /name="acquisition_unit_cost"/);
  assert.match(html, /name="request_id"/);
  assert.match(html, /Venda com baixa de estoque/);
  assert.match(html, /readonly=""[^>]*name="quantity"[^>]*value="1"/i);
});
