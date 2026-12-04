"use client";

import Image from "next/image";
import { Camera } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  maintenancePhotoEdge, maintenancePhotoLabels, maintenancePhotoLimit, maintenancePhotoPixels,
  maintenancePhotoPositions, type MaintenancePhotoPosition, type MaintenancePhotoStage
} from "@/lib/maintenance/device-photos";
import { recoverMaintenancePhotos, saveMaintenancePhoto } from "./device-photo-actions";

type Capture = { file: Blob; url: string; key: string; stage: MaintenancePhotoStage };
type Slots<T> = Partial<Record<MaintenancePhotoPosition, T>>;
const secondary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-3 py-2 text-sm font-semibold text-body focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";

async function decodeCapture(file: File) {
  if (typeof createImageBitmap === "function") {
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { image, width: image.width, height: image.height, release: () => image.close() };
  }

  const image = new window.Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Não foi possível abrir a imagem."));
      image.src = url;
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function prepareCapture(file: File): Promise<Blob> {
  if (!file.size || file.size > 25 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Use uma imagem JPEG, PNG ou WebP de até 25 MB.");
  }

  const decoded = await decodeCapture(file);
  const { image, width, height } = decoded;
  try {
    if (width * height > maintenancePhotoPixels) throw new Error("A resolução da foto é muito alta.");
    if (file.size <= maintenancePhotoLimit) return file;
    const scale = Math.min(1, maintenancePhotoEdge / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Não foi possível processar a foto.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const encode = (quality: number) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
    let result = await encode(0.9);
    if (result && result.size > maintenancePhotoLimit) result = await encode(0.8);
    if (!result || result.size > maintenancePhotoLimit) throw new Error("A foto ainda está grande demais.");
    return result;
  } finally {
    decoded.release();
  }
}

export function DevicePhotoDialog({ orderId, stage, initiallyOpen = false }: {
  orderId: string; stage: MaintenancePhotoStage; initiallyOpen?: boolean;
}) {
  const router = useRouter();
  const title = useId();
  const description = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const captures = useRef<Slots<Capture>>({});
  const readTokens = useRef<Slots<object>>({});
  const busy = useRef(false);
  const recovering = useRef(false);
  const recoveryTask = useRef<Promise<void> | null>(null);
  const [draft, setDraft] = useState<Slots<Capture>>({});
  const [reading, setReading] = useState<Slots<boolean>>({});
  const [errors, setErrors] = useState<Slots<string>>({});
  const [retry, setRetry] = useState<Slots<boolean>>({});
  const [saved, setSaved] = useState<Slots<boolean>>({});
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [recoveryNotice, setRecoveryNotice] = useState("");

  const recover = useCallback(async () => {
    if (recovering.current) return;
    recovering.current = true;
    const failed = "Não foi possível consultar envios pendentes. Feche e reabra o pop-up para tentar novamente.";
    try {
      const result = await recoverMaintenancePhotos(orderId);
      if ("error" in result) setRecoveryNotice(failed);
      else if (result.recovered > 0) {
        setRecoveryNotice(result.recovered === 1 ? "Uma foto de um envio anterior foi recuperada." : `${result.recovered} fotos de envios anteriores foram recuperadas.`);
        router.refresh();
      }
    } catch {
      setRecoveryNotice(failed);
    } finally {
      recovering.current = false;
    }
  }, [orderId, router]);

  useEffect(() => {
    if (!initiallyOpen || !dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    heading.current?.focus();
    recoveryTask.current = recover();
    const url = new URL(window.location.href);
    url.searchParams.delete("fotos");
    window.history.replaceState(null, "", url);
  }, [initiallyOpen, recover]);

  useEffect(() => () => {
    readTokens.current = {};
    for (const photo of Object.values(captures.current)) URL.revokeObjectURL(photo.url);
    captures.current = {};
  }, []);

  function reset() {
    readTokens.current = {};
    for (const photo of Object.values(captures.current)) URL.revokeObjectURL(photo.url);
    captures.current = {};
    setDraft({});
    setReading({});
    setErrors({});
    setRetry({});
    setSaved({});
  }

  function close() {
    if (busy.current) return;
    reset();
    dialog.current?.close();
    trigger.current?.focus();
  }

  async function select(position: MaintenancePhotoPosition, file: File | undefined) {
    if (!file || busy.current) return;
    const token = {};
    readTokens.current[position] = token;
    setReading(current => ({ ...current, [position]: true }));
    setErrors(current => ({ ...current, [position]: undefined }));
    try {
      const prepared = await prepareCapture(file);
      if (readTokens.current[position] !== token) return;
      const previous = captures.current[position];
      const next = { file: prepared, url: URL.createObjectURL(prepared), key: crypto.randomUUID(), stage };
      captures.current = { ...captures.current, [position]: next };
      if (previous) URL.revokeObjectURL(previous.url);
      setDraft(captures.current);
      setSaved(current => ({ ...current, [position]: false }));
    } catch (error) {
      if (readTokens.current[position] === token) {
        setErrors(current => ({ ...current, [position]: error instanceof Error && error.name === "Error"
          ? error.message : "Não foi possível abrir a imagem. Tente tirar outra foto." }));
      }
    } finally {
      if (readTokens.current[position] === token) {
        delete readTokens.current[position];
        setReading(current => ({ ...current, [position]: false }));
      }
    }
  }

  async function save() {
    const positions = maintenancePhotoPositions.filter(position => captures.current[position]);
    if (busy.current || !positions.length || Object.keys(readTokens.current).length) return;
    busy.current = true;
    setPending(true);
    setNotice("");
    let savedCount = 0;
    try {
      await recoveryTask.current;
      for (const position of positions) {
        const photo = captures.current[position];
        if (!photo) continue;
        const data = new FormData();
        data.set("orderId", orderId);
        data.set("stage", photo.stage);
        data.set("position", position);
        data.set("operationId", photo.key);
        data.set("photo", photo.file, "foto");
        try {
          const result = await saveMaintenancePhoto(data);
          if ("saved" in result) {
            savedCount++;
            URL.revokeObjectURL(photo.url);
            const next = { ...captures.current };
            delete next[position];
            captures.current = next;
            setDraft(next);
            setSaved(current => ({ ...current, [position]: true }));
            setErrors(current => ({ ...current, [position]: undefined }));
            setRetry(current => ({ ...current, [position]: false }));
          } else {
            setErrors(current => ({ ...current, [position]: result.error }));
            setRetry(current => ({ ...current, [position]: result.retry === true }));
          }
        } catch {
          setErrors(current => ({ ...current, [position]: "Resultado incerto. Salve novamente neste pop-up para conferir o envio." }));
          setRetry(current => ({ ...current, [position]: true }));
        }
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
    if (savedCount) {
      setNotice(savedCount === 1 ? "Uma foto salva." : "Duas fotos salvas.");
      router.refresh();
    }
    if (savedCount === positions.length) close();
  }

  return <div className="grid w-fit max-w-full gap-1">
    <button ref={trigger} type="button" aria-haspopup="dialog" className={secondary} onClick={() => {
      setNotice("");
      dialog.current?.showModal();
      heading.current?.focus();
      setRecoveryNotice("");
      if (!recovering.current) recoveryTask.current = recover();
    }}><Camera aria-hidden="true" size={18} />Fotos do aparelho</button>
    {notice && <p role="status" className="text-sm text-success">{notice}</p>}
    <dialog ref={dialog} aria-labelledby={title} aria-describedby={description}
      onCancel={event => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto rounded-lg border border-line bg-surface text-foreground backdrop:bg-black/50">
      <div className="grid gap-4 p-4 sm:p-5">
        <header>
          <h2 ref={heading} id={title} tabIndex={-1} className="text-lg font-semibold">Fotos do aparelho</h2>
          <p id={description} className="text-sm text-muted">Registre a frente e a traseira do celular.</p>
        </header>
        {recoveryNotice && <p role="status" className="text-sm text-body">{recoveryNotice}</p>}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {maintenancePhotoPositions.map(position => {
            const capture = draft[position];
            const label = maintenancePhotoLabels[position];
            const id = `${title}-${position}`;
            return <section key={position} aria-label={label} className="grid min-w-0 content-start gap-2 rounded-md border border-line bg-surface-muted p-3">
              <h3 className="font-semibold">{label}</h3>
              {capture
                ? <Image unoptimized width={480} height={320} src={capture.url} alt={`Prévia da ${label.toLowerCase()} do aparelho`}
                    className="max-h-56 w-full rounded bg-surface object-contain" />
                : <p className="text-sm text-muted">{saved[position] ? "Foto salva." : "Nenhuma nova foto selecionada."}</p>}
              <label className="relative grid focus-within:ring-2 focus-within:ring-focus rounded-md">
                <span className={secondary}>
                  <Camera aria-hidden="true" size={18} /> {capture ? "Refazer foto" : "Tirar foto"}
                </span>
                <input type="file" id={id} aria-label={`${capture ? "Refazer" : "Tirar"} ${label.toLowerCase()}`}
                  aria-describedby={errors[position] ? `${id}-error` : undefined}
                  accept="image/*" capture="environment" disabled={pending || reading[position] || retry[position]}
                  className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void select(position, file);
                  }} />
              </label>
              {reading[position] && <p role="status" className="text-sm text-muted">Preparando foto…</p>}
              {errors[position] && <p role="alert" id={`${id}-error`} className="text-sm text-danger">{errors[position]}</p>}
            </section>;
          })}
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
          <button type="button" disabled={pending} onClick={close} className={secondary}>Cancelar</button>
          <button type="button" disabled={pending || Object.values(reading).some(Boolean) || !Object.keys(draft).length}
            onClick={save} className="min-h-11 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50">
            {pending ? "Salvando fotos…" : "Salvar fotos"}
          </button>
        </footer>
      </div>
    </dialog>
  </div>;
}
