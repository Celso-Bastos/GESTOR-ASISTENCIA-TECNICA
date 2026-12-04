import Image from "next/image";
import Link from "next/link";
import { maintenancePhotoLabels, maintenancePhotoStages } from "@/lib/maintenance/device-photos";
import { getMaintenancePhotos } from "@/lib/maintenance/device-photo-queries";

export async function DevicePhotoHistory({ orderId, page, eventPage }: { orderId: string; page: number; eventPage: number }) {
  const { photos, hasMore, error } = await getMaintenancePhotos(orderId, page);
  function pageLink(value: number) {
    const params = new URLSearchParams({ fotosHistorico: String(value) });
    if (eventPage > 1) params.set("historico", String(eventPage));
    return `?${params}#fotos-do-aparelho`;
  }

  return <section id="fotos-do-aparelho" aria-label="Histórico de fotos do aparelho" className="grid gap-3">
    {error && <p role="alert" className="text-sm text-danger">Não foi possível carregar as fotos do aparelho.</p>}
    {maintenancePhotoStages.map(stage => {
      const group = photos.filter(photo => photo.stage === stage);
      if (!group.length) return null;
      return <div key={stage} className="grid gap-2 rounded-md border border-line bg-surface p-4">
        <h2 className="font-semibold">{stage === "intake" ? "Fotos de entrada" : "Fotos de entrega"}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {group.map(photo => {
            const src = `/manutencoes/${orderId}/fotos/${photo.id}`;
            const label = maintenancePhotoLabels[photo.position];
            return <figure key={photo.id} className="min-w-0">
              <a href={src} target="_blank" rel="noreferrer" className="block rounded-md focus-visible:ring-2 focus-visible:ring-focus">
                <Image unoptimized loading="lazy" referrerPolicy="no-referrer" width={320} height={240} src={src}
                  className="aspect-[4/3] w-full rounded-md bg-surface-muted object-contain"
                  alt={`Ampliar ${label.toLowerCase()} do aparelho`} />
              </a>
              <figcaption className="text-sm">
                {label}<br />
                <time dateTime={photo.recorded_at} className="text-muted">
                  {new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(photo.recorded_at))}
                </time>
              </figcaption>
            </figure>;
          })}
        </div>
      </div>;
    })}
    {(page > 1 || hasMore) && <nav aria-label="Páginas do histórico de fotos" className="flex flex-wrap gap-4 text-sm text-accent underline">
      {page > 1 && <Link href={pageLink(page - 1)}>Fotos mais recentes</Link>}
      {hasMore && <Link href={pageLink(page + 1)}>Fotos mais antigas</Link>}
    </nav>}
  </section>;
}
