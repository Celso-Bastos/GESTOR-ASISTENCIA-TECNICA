"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { formatPhoneBR } from "@/lib/phone";
import {
  createCustomerFromPicker,
  searchCustomersForPicker,
  type CustomerActionState,
  type CustomerPickerOption
} from "@/app/(dashboard)/clientes/actions";

const inputClass = "min-h-12 w-full rounded-md border border-line-strong bg-surface px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-accent";
const buttonClass = "min-h-11 rounded-md border border-line-strong px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60";

type SearchResult = Awaited<ReturnType<typeof searchCustomersForPicker>>;

function useCustomerSearch(term: string, page = 0) {
  const [request, setRequest] = useState<{ term: string; page: number; result: SearchResult }>();
  const [attempt, setAttempt] = useState(0);
  const active = term.trim().length >= 2;
  useEffect(() => {
    if (!active) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      let result: SearchResult;
      try {
        result = await searchCustomersForPicker(term, page);
      } catch {
        result = { error: "Falha na consulta. Verifique a conexão e tente novamente." };
      }
      if (current) setRequest({ term, page, result });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [term, page, active, attempt]);

  const result = active && request?.term === term && request.page === page ? request.result : undefined;
  return { result, pending: active && !result, retry: () => {
    setRequest(undefined);
    setAttempt(value => value + 1);
  } };
}

function CustomerChoice({ customer, onChoose }: { customer: CustomerPickerOption; onChoose: () => void }) {
  return (
    <button type="button" onClick={onChoose} className={buttonClass + " w-full break-words text-left"}>
      {customer.name}{customer.phone && <span className="block text-muted">{formatPhoneBR(customer.phone)}</span>}
    </button>
  );
}

function QuickCustomerDialog({ initialName, onClose, onChoose }: {
  initialName: string;
  onClose: () => void;
  onChoose: (customer: CustomerPickerOption) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [name, setName] = useState(initialName);
  const [state, setState] = useState<CustomerActionState>({});
  const heading = useId();
  const errorId = useId();
  const { result } = useCustomerSearch(name.trim().slice(0, 80));

  useEffect(() => {
    dialog.current?.showModal();
    nameInput.current?.focus();
  }, []);

  function close() {
    if (saving.current) return;
    dialog.current?.close();
    onClose();
  }

  function confirm(customer: CustomerPickerOption) {
    dialog.current?.close();
    onChoose(customer);
  }

  function chooseExisting(customer: CustomerPickerOption) {
    if (!saving.current) confirm(customer);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (saving.current) return;
    const data = new FormData(event.currentTarget);
    saving.current = true;
    setPending(true);
    setState({});
    try {
      const response = await createCustomerFromPicker(data);
      if (response.customer) confirm(response.customer);
      else setState(response);
    } catch {
      setState({ error: "Não foi possível confirmar o cadastro. Antes de tentar novamente, pesquise pelo telefone informado ou pelo nome se o cadastro estiver sem telefone." });
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  const duplicate = state.duplicate;

  return createPortal(
    <dialog ref={dialog} aria-labelledby={heading} onCancel={event => {
      event.preventDefault();
      close();
    }} className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none bg-surface p-4 text-foreground backdrop:bg-black/50 sm:inset-y-0 sm:left-auto sm:right-0 sm:w-full sm:max-w-lg sm:p-6">
      <h2 id={heading} className="mb-5 text-xl font-semibold">Novo cliente</h2>
      <form onSubmit={submit} method="post" aria-busy={pending} className="grid gap-4">
        <fieldset disabled={pending} className="grid gap-4">
          <label className="grid gap-1">Nome
            <input ref={nameInput} name="name" value={name} onChange={event => setName(event.target.value)}
              required minLength={2} maxLength={120} autoComplete="name" className={inputClass} />
          </label>
          {!!result?.customers?.length && <div className="grid gap-2">
            <p className="text-sm text-muted">Há nomes semelhantes. Confira antes de cadastrar.</p>
            {result.customers.slice(0, 3).map(customer =>
              <CustomerChoice key={customer.id} customer={customer} onChoose={() => chooseExisting(customer)} />)}
          </div>}
          <label className="grid gap-1">Telefone com DDD (opcional)
            <input name="phone" type="tel" autoComplete="tel" className={inputClass} onChange={() => setState({})}
              aria-describedby={state.error ? errorId : undefined} />
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input name="whatsapp_opt_in" type="checkbox" />
            Cliente autorizou mensagens por WhatsApp
          </label>
        </fieldset>
        {state.error && <p id={errorId} role="alert" className="text-sm text-danger">{state.error}</p>}
        {duplicate && <CustomerChoice customer={duplicate} onChoose={() => chooseExisting(duplicate)} />}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className={buttonClass}>{pending ? "Salvando…" : "Cadastrar cliente"}</button>
          <button type="button" disabled={pending} onClick={close} className={buttonClass}>Cancelar</button>
        </div>
      </form>
    </dialog>, document.body
  );
}

export function CustomerPicker({ initialCustomer = null, required = false, onSelectionChange }: {
  initialCustomer?: CustomerPickerOption | null;
  required?: boolean;
  onSelectionChange?: (customer: CustomerPickerOption | null) => void;
}) {
  const [selected, setSelected] = useState(initialCustomer);
  const [searching, setSearching] = useState(!initialCustomer);
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const focus = useRef<HTMLElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const disconnectedFormId = useId();
  const { result, pending, retry } = useCustomerSearch(searching ? term : "", page);

  function choose(customer: CustomerPickerOption) {
    setSelected(customer);
    onSelectionChange?.(customer);
    setSearching(false);
    setTerm("");
    setPage(0);
    setDialogOpen(false);
    summary.current?.focus();
  }

  function openSearch() {
    setSearching(true);
    window.requestAnimationFrame(() => searchField.current?.focus());
  }

  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="text-sm font-medium text-body">Cliente{required ? "" : " (opcional)"}</legend>
      <input type="hidden" name="customer_id" value={selected?.id ?? ""} />
      <div ref={summary} tabIndex={-1} className="break-words focus-visible:outline-2 focus-visible:outline-accent">
        {selected ? <p>{selected.name}{selected.phone && <span className="block text-sm text-muted">{formatPhoneBR(selected.phone)}</span>}</p>
          : <p className="text-sm text-muted">{required ? "Selecione um cliente para a manutenção." : "Sem cliente vinculado"}</p>}
      </div>
      {searching && <>
        <label className="grid gap-1 text-sm">Pesquisar cliente
          <input ref={searchField} type="search" maxLength={80} placeholder="Digite o nome ou telefone"
            form={disconnectedFormId} className={inputClass} value={term} onChange={event => {
              setTerm(event.target.value);
              setPage(0);
            }} />
        </label>
        <div role="status" className="text-sm text-muted">
          {pending ? "Buscando clientes…" : result?.customers?.length === 0 ? "Nenhum cliente encontrado."
            : result?.customers?.length ? `${result.customers.length} clientes nesta página.` : null}
        </div>
        {result?.error && <div role="alert" className="grid gap-2 text-sm">{result.error}
          <button type="button" onClick={retry} className={buttonClass}>Tentar novamente</button>
        </div>}
        {!!result?.customers?.length && <ul className="grid gap-1">
          {result.customers.map(customer => <li key={customer.id}>
            <CustomerChoice customer={customer} onChoose={() => choose(customer)} />
          </li>)}
        </ul>}
        <div className="flex flex-wrap gap-2">
          {page > 0 && <button type="button" className={buttonClass} onClick={() => setPage(page - 1)}>Anterior</button>}
          {result?.hasMore && <button type="button" className={buttonClass} onClick={() => setPage(page + 1)}>Próxima</button>}
        </div>
      </>}
      <div className="flex flex-wrap gap-2">
        {selected && !searching && <button type="button" className={buttonClass} onClick={openSearch}>Alterar cliente</button>}
        {selected && searching && <button type="button" className={buttonClass} onClick={() => choose(selected)}>Manter cliente</button>}
        {!required && selected && <button type="button" className={buttonClass} onClick={() => {
          setSelected(null);
          onSelectionChange?.(null);
          openSearch();
        }}>Remover seleção</button>}
        <button type="button" className={buttonClass} onClick={event => {
          focus.current = event.currentTarget;
          setDialogOpen(true);
        }}>Novo cliente</button>
      </div>
      {dialogOpen && <QuickCustomerDialog
        initialName={/\p{L}/u.test(term) ? term.trim() : ""}
        onClose={() => {
          setDialogOpen(false);
          focus.current?.focus();
        }} onChoose={choose} />}
    </fieldset>
  );
}
