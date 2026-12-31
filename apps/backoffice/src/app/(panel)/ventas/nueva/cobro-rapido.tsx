"use client";
import { useActionState, useMemo, useRef, useState } from "react";
import { aCentavos, importe } from "@nailnet/domain/catalogo";
import { MOTIVOS_BONIFICACION, MOTIVOS_CAMBIO_PROFESIONAL } from "@nailnet/domain/comisiones";
import { totalesConMedio, preciosConMedio, textoAjuste, type LineaPrecio, type MedioCalculo, type Redondeo } from "@nailnet/domain/medios-pago";
import { aMilesimas } from "@nailnet/domain/stock";
import type { Estado } from "@/components/formulario";
import { BuscadorServicio } from "@/components/buscador-servicio";

/**
 * Cobro rápido (D22, doc 32, etapa 2). Arriba la comanda, una línea por servicio (se agregan con «+ Agregar
 * servicio»); abajo «¿Cómo paga?»: un botón por medio de la sede con el total a cobrar ya calculado (precio
 * fijo del servicio o ajuste del medio por ítem, redondeo, descuento manual y seña). Al elegir el medio,
 * cada línea muestra su precio con ese medio. El caso normal son dos toques: el medio y «Cobrar».
 * «Paga con dos medios» reparte el total con el precio que elija el mostrador (por defecto, la lista).
 * Los números salen de las mismas funciones de dominio que usa el servidor, así que lo que se ve es lo
 * que se registra.
 */

export type MedioCobroRapido = { id: string; nombre: string; tipo: string; ajuste: string };
type ItemTurno = { reservaItemId: string; servicioId: string; profesionalId: string; precio: string };
type Props = {
  accion: (estado: Estado, form: FormData) => Promise<Estado>;
  sedeId: string; reservaId: string | null; clave: string;
  turnoItems: ItemTurno[];
  /** `fijos`: precio fijo del servicio por medio (id del medio → importe). */
  servicios: { id: string; nombre: string; categoria: string; duracionMinutos: number; precioLista: string | null; fijos: Record<string, string> }[];
  /** `servicioIds`: los servicios que tiene habilitados (doc 57). */
  profesionales: { id: string; nombre: string; servicioIds: string[] }[];
  productos: { id: string; nombre: string; precio: string; stock: string }[];
  medios: MedioCobroRapido[]; redondeo: Redondeo; anticipo: string;
  /** Doc 68: lo que la clienta tiene a favor en la sede («0.00» si nada). */
  saldoAFavor: string; cajaAbierta: boolean;
  maxServicios: number; maxProductos: number;
  /** Doc 35: busca una gift card por código (server action). Sin ella, el cobro no ofrece canjear. */
  buscarGiftCard?: (sedeId: string, codigo: string) => Promise<{ ok?: GiftCardBuscada; error?: string }>;
  /** Doc 69: packs que se pueden vender en este cobro y los de la clienta que se pueden usar. */
  packs: { venta: PackEnVenta[]; clienta: PackDeClienta[] };
};
export type PackEnVenta = { id: string; nombre: string; servicioId: string; servicio: string; sesiones: string; precio: string };
/** `reservaItemId`: el servicio del turno que ya tiene una sesión puesta. `porPagar`: lo reservó en el portal y se paga hoy. */
export type PackDeClienta = { packClienteId: string; nombre: string; servicioId: string; disponibles: number; vence: string | null; porPagar: boolean; precio: string; reservaItemId: string | null };
/** La línea se paga con el pack que se compra en este cobro (el mismo valor que espera el servidor). */
const NUEVO = "NUEVO";
type FilaServicio = {
  clave: number; servicioId: string; profesionalId: string; reservaItemId: string | null;
  /** Precio escrito a mano (la excepción). `editando`: se muestra el campo. */
  precio: string; editando: boolean;
  bonificado: boolean; motivo: string; trabajoDe: string;
  /** Doc 57: por qué lo hizo alguien distinto del turno. */
  motivoCambio: string;
  /** Doc 35: el servicio de la gift card que se canjea en esta línea (vacío = se cobra). */
  giftCardItemId: string;
  /** Doc 69: el pack de la clienta con el que se paga la línea, o NUEVO. Vacío = se cobra. */
  sesionPack: string;
};
/** Gift card buscada por código para canjear sus servicios en este cobro. */
export type GiftCardBuscada = { codigo: string; estado: string; problema: string | null; para: string | null; vence: string; items: { id: string; servicioId: string; servicio: string; canjeado: boolean }[] };
type FilaProducto = { clave: number; productoId: string; cantidad: string };

const $ = (c: bigint) => `$${(c / 100n).toLocaleString("es-AR")}${c % 100n ? `,${(c % 100n).toString().padStart(2, "0")}` : ""}`;
const centavos = (s: string) => aCentavos(s) ?? 0n;
const PATRON_IMPORTE = "\\d{1,10}([.,]\\d{1,2})?";
const LISTA: MedioCalculo = { id: "", ajuste: 0n };

/** Con qué se paga un servicio que ya vino del turno con una sesión. */
const sesionDe = (k: PackDeClienta | undefined) => !k ? "" : k.porPagar ? NUEVO : k.packClienteId;

export function CobroRapido(p: Props) {
  const [estado, enviar, pendiente] = useActionState(p.accion, undefined);
  const contador = useRef(0);
  const nueva = () => ++contador.current;
  const filaServicio = (x: Partial<FilaServicio> = {}): FilaServicio => ({ clave: nueva(), servicioId: "", profesionalId: "", reservaItemId: null, precio: "", editando: false, bonificado: false, motivo: "", trabajoDe: "", motivoCambio: "", giftCardItemId: "", sesionPack: "", ...x });
  const [servicios, setServicios] = useState<FilaServicio[]>(() => p.turnoItems.map(i => filaServicio({ servicioId: i.servicioId, profesionalId: i.profesionalId, reservaItemId: i.reservaItemId, sesionPack: sesionDe(p.packs.clienta.find(k => k.reservaItemId === i.reservaItemId)) })));
  // Doc 69: qué pack compra en este cobro. El que reservó en el portal viene elegido: se paga hoy.
  const enVenta = [
    ...p.packs.clienta.filter(k => k.porPagar).map(k => ({ valor: `packClienteId:${k.packClienteId}`, servicioId: k.servicioId, precio: k.precio, texto: `${k.nombre} · reservado en el portal` })),
    ...p.packs.venta.filter(k => !p.packs.clienta.some(r => r.porPagar && r.nombre === k.nombre)).map(k => ({ valor: `packId:${k.id}`, servicioId: k.servicioId, precio: k.precio, texto: `${k.nombre} (${k.sesiones} de ${k.servicio})` })),
  ];
  const delPortal = enVenta.find(k => k.valor.startsWith("packClienteId:"));
  const [compra, setCompra] = useState(delPortal?.valor ?? "");
  const packNuevo = enVenta.find(k => k.valor === compra) ?? null;
  function comprarPack(valor: string) {
    const nuevo = enVenta.find(k => k.valor === valor);
    setCompra(valor);
    // La primera línea de ese servicio pasa a ser la primera sesión; se puede destildar en la línea.
    setServicios(fs => {
      const n = nuevo ? fs.findIndex(f => f.servicioId === nuevo.servicioId && !f.bonificado && !f.giftCardItemId && (!f.sesionPack || f.sesionPack === NUEVO)) : -1;
      return fs.map((f, i) => i === n ? { ...f, sesionPack: NUEVO, precio: "", editando: false } : f.sesionPack === NUEVO ? { ...f, sesionPack: "" } : f);
    });
  }
  /** Con qué pack se puede pagar la línea: el ya elegido, uno de la clienta con sesiones o el que compra ahora. */
  const packPara = (f: FilaServicio): { valor: string; texto: string } | null => {
    const suyo = p.packs.clienta.find(k => !k.porPagar && k.servicioId === f.servicioId && (f.sesionPack === k.packClienteId || (k.reservaItemId !== null && k.reservaItemId === f.reservaItemId)
      || k.disponibles > servicios.filter(x => x !== f && x.sesionPack === k.packClienteId && x.reservaItemId !== k.reservaItemId).length));
    if (suyo && f.sesionPack !== NUEVO) return { valor: suyo.packClienteId, texto: suyo.nombre };
    return packNuevo?.servicioId === f.servicioId ? { valor: NUEVO, texto: "el pack que compra" } : null;
  };
  const [productos, setProductos] = useState<FilaProducto[]>(() => p.reservaId ? [] : [{ clave: nueva(), productoId: "", cantidad: "1" }]);
  const [descuento, setDescuento] = useState("");
  const [medioId, setMedioId] = useState<string | null>(null);
  const [dividir, setDividir] = useState(false);
  const [precioDividir, setPrecioDividir] = useState("");
  const [partes, setPartes] = useState([
    { medio: p.medios.find(m => m.tipo === "EFECTIVO")?.id ?? p.medios[0]?.id ?? "", monto: "" },
    { medio: p.medios.find(m => m.tipo === "TARJETA_DEBITO")?.id ?? p.medios[1]?.id ?? p.medios[0]?.id ?? "", monto: "" },
  ]);
  const [referencia, setReferencia] = useState("");
  // Doc 35: gift card para canjear. Cada servicio suyo disponible se puede usar en una línea del mismo servicio.
  const [codigoGc, setCodigoGc] = useState("");
  const [gc, setGc] = useState<{ tarjeta?: GiftCardBuscada; error?: string; buscando?: boolean }>({});
  const usables = gc.tarjeta && !gc.tarjeta.problema ? gc.tarjeta.items.filter(i => !i.canjeado) : [];
  /** El servicio de la tarjeta que puede usar la línea: el ya elegido, o uno del mismo servicio libre. */
  const canjePara = (f: FilaServicio) => f.giftCardItemId ? usables.find(i => i.id === f.giftCardItemId)
    : usables.find(i => i.servicioId === f.servicioId && !servicios.some(x => x.giftCardItemId === i.id));
  async function buscarGc() {
    if (!p.buscarGiftCard || !codigoGc.trim()) return;
    setGc({ buscando: true });
    const r = await p.buscarGiftCard(p.sedeId, codigoGc);
    setGc(r.ok ? { tarjeta: r.ok } : { error: r.error ?? "No pudimos buscar la gift card" });
    // Una tarjeta nueva reemplaza a la anterior: sus canjes se desmarcan.
    setServicios(s => s.map(f => ({ ...f, giftCardItemId: "" })));
  }

  const anticipo = centavos(p.anticipo);
  const disponible = centavos(p.saldoAFavor);
  const [usarSaldo, setUsarSaldo] = useState(true);
  const servicioPorId = useMemo(() => new Map(p.servicios.map(s => [s.id, s])), [p.servicios]);
  const productoPorId = useMemo(() => new Map(p.productos.map(x => [x.id, x])), [p.productos]);
  const itemTurno = useMemo(() => new Map(p.turnoItems.map(i => [i.reservaItemId, i])), [p.turnoItems]);
  const medioPorId = useMemo(() => new Map(p.medios.map(m => [m.id, { ...m, ajusteN: BigInt(m.ajuste) }])), [p.medios]);

  // Líneas antes de elegir el medio, con el mismo criterio que el repositorio: el ítem del turno con el
  // mismo servicio va al precio pactado; un servicio agregado, a la lista de la sede. Un bonificado se cobra 0.
  const filasServicio = servicios.filter(f => f.servicioId);
  const filasProducto = productos.filter(f => f.productoId);
  const listaServicio = (f: FilaServicio) => {
    const t = f.reservaItemId ? itemTurno.get(f.reservaItemId) : undefined;
    if (t && t.servicioId === f.servicioId) return centavos(t.precio);
    const lista = servicioPorId.get(f.servicioId)?.precioLista;
    return lista ? centavos(lista) : null;
  };
  const fijosServicio = (id: string) => Object.fromEntries(Object.entries(servicioPorId.get(id)?.fijos ?? {}).map(([m, v]) => [m, centavos(v)]));
  const lineas: LineaPrecio[] = [
    ...filasServicio.map(f => ({ cantidad: 1000n, lista: listaServicio(f), fijos: fijosServicio(f.servicioId), editado: f.bonificado || f.giftCardItemId || f.sesionPack ? 0n : f.precio.trim() ? aCentavos(f.precio) : null })),
    ...filasProducto.map(f => ({ cantidad: aMilesimas(f.cantidad || "1") ?? 1000n, lista: centavos(productoPorId.get(f.productoId)?.precio ?? "0"), editado: null })),
    ...(packNuevo ? [{ cantidad: 1000n, lista: centavos(packNuevo.precio), editado: null }] : []),
  ];
  const desc = descuento.trim() ? aCentavos(descuento) : 0n;
  const calculo = (id: string): MedioCalculo => { const m = medioPorId.get(id); return m ? { id: m.id, ajuste: m.ajusteN } : LISTA; };
  const totales = (m: MedioCalculo) => lineas.length && desc !== null ? totalesConMedio(lineas, m, p.redondeo, desc, anticipo, usarSaldo ? disponible : 0n) : null;

  const elegido = medioId ? medioPorId.get(medioId) ?? null : null;
  // Precio aplicado: el del medio elegido; al dividir, el que elija el mostrador (vacío = lista).
  const medioPrecio = dividir ? precioDividir : medioId ?? "";
  const aplicado = calculo(medioPrecio);
  const t = totales(aplicado);
  const precios = lineas.length ? preciosConMedio(lineas, aplicado, p.redondeo) : null;
  const aCobrar = t && !("error" in t) ? t.aCobrar : null;
  const primera = centavos(partes[0]!.monto);
  const parte1 = aCobrar === null ? 0n : primera > aCobrar ? aCobrar : primera;
  const resto = aCobrar === null ? 0n : aCobrar - parte1;
  const tipoDe = (id: string) => medioPorId.get(id)?.tipo;
  const efectivoSinCaja = !p.cajaAbierta && (dividir
    ? (tipoDe(partes[0]!.medio) === "EFECTIVO" && parte1 > 0n) || (tipoDe(partes[1]!.medio) === "EFECTIVO" && resto > 0n)
    : elegido?.tipo === "EFECTIVO");
  const nombreAplicado = dividir ? (medioPrecio ? `precio de ${medioPorId.get(medioPrecio)?.nombre}` : "lista") : elegido ? `con ${elegido.nombre}` : "lista";

  const nombreDe = (id: string | undefined) => p.profesionales.find(x => x.id === id)?.nombre ?? "";
  const cambiarServicio = (clave: number, cambio: Partial<FilaServicio>) => setServicios(s => s.map(f => f.clave === clave ? { ...f, ...cambio } : f));
  const cambiarProducto = (clave: number, cambio: Partial<FilaProducto>) => setProductos(s => s.map(f => f.clave === clave ? { ...f, ...cambio } : f));
  const textoBoton = pendiente ? "Registrando…" : aCobrar === 0n ? "Registrar venta" : aCobrar === null ? "Cobrar" : dividir || elegido ? `Cobrar ${$(aCobrar)}` : "Elegí cómo paga";

  // React vacía el formulario al terminar la acción: con un error, «Usar su saldo a favor» volvería a marcarse en pantalla.
  return <form action={enviar} onReset={e => e.preventDefault()} className="formulario cobro-rapido">
    <input type="hidden" name="sedeId" value={p.sedeId} />
    {p.reservaId && <input type="hidden" name="reservaId" value={p.reservaId} />}
    <input type="hidden" name="clave" value={p.clave} />
    <input type="hidden" name="medioPrecio" value={medioPrecio} />

    {p.reservaId && <section className="cobro-bloque" aria-labelledby="c-comanda">
      <h2 id="c-comanda" className="cobro-titulo">Servicios realizados</h2>
      {servicios.length > 0 ? <div className="comanda">
        <div className="comanda-cabecera" aria-hidden="true"><span>Servicio</span><span>Staff</span><span className="num">Precio</span><span /></div>
        {servicios.map((f, i) => {
          const n = filasServicio.indexOf(f);
          const lista = n >= 0 ? lineas[n]!.lista : null;
          const conMedio = n >= 0 && precios && !("error" in precios) ? precios.medio[n] ?? null : null;
          const cobrado = f.bonificado || f.giftCardItemId || f.sesionPack ? 0n : f.precio.trim() ? aCentavos(f.precio) : conMedio;
          const canje = f.servicioId && !f.bonificado && !f.sesionPack ? canjePara(f) : undefined;
          const pack = f.servicioId && !f.bonificado && !f.giftCardItemId ? packPara(f) : null;
          // Doc 57: la comisión va a quien figure acá; si no es quien dice el turno, se avisa y se pide el motivo.
          const delTurno = f.reservaItemId ? itemTurno.get(f.reservaItemId)?.profesionalId : undefined;
          const cambio = !!delTurno && !!f.profesionalId && f.profesionalId !== delTurno;
          const hacen = p.profesionales.filter(x => x.servicioIds.includes(f.servicioId));
          const otras = p.profesionales.filter(x => !x.servicioIds.includes(f.servicioId));
          const noLoHace = !!f.servicioId && otras.some(x => x.id === f.profesionalId);
          return <div key={f.clave} className={`comanda-linea${f.bonificado ? " bonificada" : ""}${cambio ? " cambiada" : ""}`}>
            {f.reservaItemId && <input type="hidden" name={`reservaItem_${i}`} value={f.reservaItemId} />}
            {/* Reunión con Sicurella (2026-12-02): buscador en vez de un desplegable largo. */}
            <BuscadorServicio id={`servicio_${i}`} servicios={p.servicios} valor={f.servicioId} placeholder="Buscá el servicio"
              pista={id => { const l = servicioPorId.get(id)?.precioLista; return l ? `lista ${$(centavos(l))}` : "sin lista"; }}
              onElegir={id => cambiarServicio(f.clave, { servicioId: id, precio: "", editando: false, sesionPack: "" })} />
            <select name={`profesional_${i}`} aria-label={`Staff del servicio ${i + 1}`} value={f.profesionalId} onChange={e => cambiarServicio(f.clave, { profesionalId: e.target.value })} required>
              <option value="">Elegí quién lo hizo</option>
              {f.servicioId && hacen.length > 0 && otras.length > 0
                ? <>
                  <optgroup label="Hacen este servicio">{hacen.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}</optgroup>
                  <optgroup label="No lo tienen habilitado">{otras.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}</optgroup>
                </>
                : p.profesionales.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select>
            <div className="comanda-precio">
              {f.editando && !f.bonificado
                ? <input name={`precio_${i}`} inputMode="decimal" value={f.precio} autoFocus onChange={e => cambiarServicio(f.clave, { precio: e.target.value })} pattern={PATRON_IMPORTE}
                  placeholder={conMedio !== null ? importe(conMedio).replace(".", ",") : "Precio"} aria-label={`Precio cobrado del servicio ${i + 1}`} />
                : <>
                  {!f.bonificado && f.precio && <input type="hidden" name={`precio_${i}`} value={f.precio} />}
                  <strong>{!f.servicioId ? "—" : cobrado === null ? "Sin precio" : $(cobrado)}</strong>
                </>}
              {f.servicioId && <small>
                {f.giftCardItemId ? "con gift card: no se cobra"
                  : f.sesionPack ? `con ${pack?.texto ?? "pack"}: no se cobra`
                  : f.bonificado ? "bonificado: no se cobra"
                  : f.precio.trim() ? "precio a mano"
                  : lista === null && conMedio === null ? "sin lista: indicá el precio"
                  : conMedio !== null && lista !== null && conMedio !== lista ? <>lista <s>{$(lista)}</s></>
                  : "precio de lista"}
              </small>}
            </div>
            <div className="comanda-acciones">
              {f.servicioId && !f.bonificado && !f.sesionPack && (f.editando || f.precio
                ? <button type="button" className="enlace" onClick={() => cambiarServicio(f.clave, { precio: "", editando: false })}>Usar el calculado</button>
                : <button type="button" className="enlace" onClick={() => cambiarServicio(f.clave, { editando: true })}>Cambiar precio</button>)}
              {f.servicioId && !f.giftCardItemId && !f.sesionPack && <button type="button" className="enlace" aria-pressed={f.bonificado} onClick={() => cambiarServicio(f.clave, { bonificado: !f.bonificado })}>{f.bonificado ? "No bonificar" : "Bonificar"}</button>}
              {canje && <button type="button" className="enlace" aria-pressed={!!f.giftCardItemId} onClick={() => cambiarServicio(f.clave, { giftCardItemId: f.giftCardItemId ? "" : canje.id, precio: "", editando: false })}>{f.giftCardItemId ? "Sin gift card" : "Con gift card"}</button>}
              {pack && <button type="button" className="enlace" aria-pressed={!!f.sesionPack} onClick={() => cambiarServicio(f.clave, { sesionPack: f.sesionPack ? "" : pack.valor, precio: "", editando: false })}>{f.sesionPack ? "Sin pack" : "Con pack"}</button>}
              {f.sesionPack && <input type="hidden" name={`pack_${i}`} value={f.sesionPack} />}
              {f.giftCardItemId && <input type="hidden" name={`giftCard_${i}`} value={f.giftCardItemId} />}
              <button type="button" className="quitar" aria-label={`Quitar el servicio ${i + 1}`} title={f.reservaItemId ? "No se hizo: quitar" : "Quitar"} onClick={() => setServicios(s => s.filter(x => x.clave !== f.clave))}>×</button>
            </div>
            {(cambio || noLoHace) && <div className="cambio-detalle" role="group" aria-label={`Quién hizo el servicio ${i + 1}`}>
              {cambio && <p role="status">Turno: <strong>{nombreDe(delTurno)}</strong> → Cobra la comisión: <strong>{nombreDe(f.profesionalId)}</strong></p>}
              {noLoHace && <p>{nombreDe(f.profesionalId)} no tiene habilitado este servicio: revisá que sea quien lo hizo.</p>}
              {cambio && <>
                <input name={`motivoCambio_${i}`} list="motivos-cambio" maxLength={200} value={f.motivoCambio} onChange={e => cambiarServicio(f.clave, { motivoCambio: e.target.value })} placeholder="¿Por qué cambia? (obligatorio)" aria-label={`Motivo del cambio de staff del servicio ${i + 1}`} required minLength={3} />
                <button type="button" className="enlace" onClick={() => cambiarServicio(f.clave, { profesionalId: delTurno, motivoCambio: "" })}>Volver a {nombreDe(delTurno)}</button>
              </>}
            </div>}
            {f.bonificado && <div className="bonif-detalle" role="group" aria-label={`Bonificación del servicio ${i + 1}`}>
              <input type="hidden" name={`bonificado_${i}`} value="on" />
              <input name={`motivoBonif_${i}`} list="motivos-bonificacion" maxLength={200} value={f.motivo} onChange={e => cambiarServicio(f.clave, { motivo: e.target.value })} placeholder="Motivo (obligatorio)" aria-label={`Motivo de la bonificación del servicio ${i + 1}`} required minLength={3} />
              <select name={`trabajoDe_${i}`} value={f.trabajoDe} onChange={e => cambiarServicio(f.clave, { trabajoDe: e.target.value })} aria-label={`Staff del trabajo original del servicio ${i + 1}`}>
                <option value="">Trabajo original de… (opcional)</option>
                {p.profesionales.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}
              </select>
            </div>}
          </div>;
        })}
      </div> : <p className="ayuda">No hay servicios en la comanda.</p>}
      {servicios.length < p.maxServicios && <button type="button" className="secundario agregar" onClick={() => setServicios(s => [...s, filaServicio()])}>+ Agregar servicio</button>}
      <datalist id="motivos-cambio">{MOTIVOS_CAMBIO_PROFESIONAL.map(m => <option key={m} value={m} />)}</datalist>
      <datalist id="motivos-bonificacion">{MOTIVOS_BONIFICACION.map(m => <option key={m} value={m} />)}</datalist>
      {enVenta.length > 0 && <div className="gift-card-canje">
        <label className="en-linea sin-margen">¿Compra un pack?
          <select value={compra} onChange={e => comprarPack(e.target.value)}>
            <option value="">No</option>
            {enVenta.map(k => <option key={k.valor} value={k.valor}>{k.texto} · {$(centavos(k.precio))}</option>)}
          </select>
        </label>
        {packNuevo && <><input type="hidden" name="packVenta" value={compra} />
          <p className="alerta ok" role="status">Se suma el pack completo a este cobro. {servicios.some(f => f.sesionPack === NUEVO) ? "El servicio marcado «con el pack que compra» es su primera sesión." : "Si el servicio de hoy es la primera sesión, tocá «Con pack» en su línea."}</p></>}
        {!packNuevo && delPortal && <p className="alerta aviso" role="status">Había reservado un pack en el portal. Si no lo lleva, se cobra el servicio de hoy y ese pack se da de baja.</p>}
      </div>}
      {p.buscarGiftCard && <div className="gift-card-canje">
        <label className="en-linea sin-margen">¿Trae gift card?
          <input value={codigoGc} onChange={e => setCodigoGc(e.target.value)} placeholder="SIC-XXXX-XXXX" maxLength={20} autoComplete="off" aria-label="Código de la gift card"
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void buscarGc(); } }} />
          <button type="button" className="secundario" onClick={() => void buscarGc()} disabled={gc.buscando || !codigoGc.trim()}>{gc.buscando ? "Buscando…" : "Buscar"}</button>
        </label>
        {gc.error && <p className="alerta error" role="alert">{gc.error}</p>}
        {gc.tarjeta && <p className={`alerta ${gc.tarjeta.problema ? "error" : "ok"}`} role="status">
          <strong>{gc.tarjeta.codigo}</strong>{gc.tarjeta.para ? ` · para ${gc.tarjeta.para}` : ""}: {gc.tarjeta.problema ?? `disponible ${usables.map(i => i.servicio).join(", ") || "nada"}. Tocá «Con gift card» en la línea del servicio.`}
        </p>}
      </div>}
      <p className="ayuda">El precio sale de cómo paga. «Cambiar precio» es para una excepción: ese precio no se ajusta. «Bonificar»: no se le cobra a la clienta; quien lo hizo cobra su comisión igual. Agregar un servicio no ocupa agenda.</p>
    </section>}

    <section className="cobro-bloque" aria-labelledby="c-productos">
      <h2 id="c-productos" className="cobro-titulo">Productos {p.reservaId && <span className="opcional">(opcional)</span>}</h2>
      {p.productos.length ? <>
        {productos.map((f, i) => <div key={f.clave} className="producto-linea">
          <BuscadorServicio id={`producto_${i}`} servicios={p.productos} valor={f.productoId} placeholder="Buscá el producto" sustantivo="producto"
            pista={id => { const x = productoPorId.get(id); return x ? `lista ${$(centavos(x.precio))} · hay ${x.stock}` : ""; }}
            onElegir={id => cambiarProducto(f.clave, { productoId: id })} />
          <input name={`cantidad_${i}`} inputMode="decimal" value={f.cantidad} onChange={e => cambiarProducto(f.clave, { cantidad: e.target.value })} placeholder="Cantidad" aria-label={`Cantidad ${i + 1}`} />
          <button type="button" className="quitar" aria-label={`Quitar el producto ${i + 1}`} title="Quitar" onClick={() => setProductos(s => s.filter(x => x.clave !== f.clave))}>×</button>
        </div>)}
        {productos.length < p.maxProductos && <button type="button" className="secundario agregar" onClick={() => setProductos(s => [...s, { clave: nueva(), productoId: "", cantidad: "1" }])}>+ Agregar producto</button>}
      </> : <p className="ayuda">No hay productos vendibles con precio en esta sede.</p>}
    </section>

    <section className="cobro-bloque" aria-labelledby="c-pago">
      <div className="cobro-titulo-fila">
        <h2 id="c-pago" className="cobro-titulo">¿Cómo paga?</h2>
        <button type="button" className="enlace" onClick={() => { setDividir(d => !d); setMedioId(null); }}>{dividir ? "Paga con un solo medio" : "Paga con dos medios"}</button>
      </div>
      {!dividir && <div className="cobro-medios" role="radiogroup" aria-label="Medio de pago">
        {p.medios.map(m => {
          const tm = totales(calculo(m.id));
          const total = !tm ? "—" : "error" in tm ? "revisar" : $(tm.aCobrar);
          return <button key={m.id} type="button" role="radio" aria-checked={medioId === m.id} aria-label={`${m.nombre}: ${total}`} className={`cobro-medio${medioId === m.id ? " elegido" : ""}`} onClick={() => setMedioId(m.id)}>
            <span className="cobro-medio-nombre">{m.nombre} <small>{textoAjuste(BigInt(m.ajuste))}</small></span>
            <span className="cobro-medio-total">{total}</span>
          </button>;
        })}
      </div>}

      {dividir && <div className="dividir">
        <label className="campo">Precio que se aplica
          <select value={precioDividir} onChange={e => setPrecioDividir(e.target.value)}>
            <option value="">Lista</option>
            {p.medios.map(m => <option key={m.id} value={m.id}>El de {m.nombre} ({textoAjuste(BigInt(m.ajuste))})</option>)}
          </select>
        </label>
        {partes.map((x, i) => <div key={i} className="dividir-parte">
          <select name={`medio_${i}`} aria-label={`Medio ${i + 1}`} value={x.medio} onChange={e => setPartes(s => s.map((y, j) => j === i ? { ...y, medio: e.target.value } : y))}>
            {p.medios.map(m => <option key={m.id} value={m.id}>{m.nombre}</option>)}
          </select>
          {i === 0
            ? <input name="monto_0" inputMode="decimal" value={x.monto} onChange={e => setPartes(s => s.map((y, j) => j === 0 ? { ...y, monto: e.target.value } : y))} placeholder="Monto $" pattern={PATRON_IMPORTE} aria-label="Monto del primer medio" />
            : <input name="monto_1" readOnly value={resto > 0n ? importe(resto) : ""} placeholder="El resto" aria-label="Monto del segundo medio (lo que falta)" />}
        </div>)}
        <p className="ayuda">Escribí cuánto paga con el primer medio: el segundo completa lo que falta.</p>
      </div>}

      {!dividir && elegido && aCobrar !== null && aCobrar > 0n && <>
        <input type="hidden" name="medio_0" value={elegido.id} />
        <input type="hidden" name="monto_0" value={importe(aCobrar)} />
      </>}
      <input type="hidden" name="referencia_0" value={referencia} />

      <div className="cobro-cierre">
        <div className="cobro-extras">
          <label className="campo">Descuento manual ($)
            <input name="descuento" inputMode="decimal" value={descuento} onChange={e => setDescuento(e.target.value)} placeholder="0" pattern={PATRON_IMPORTE} title="Pesos, con hasta 2 decimales y sin separador de miles" />
          </label>
          <label className="campo"><span>Referencia <span className="opcional">(n.º de operación, cupón…)</span></span>
            <input value={referencia} onChange={e => setReferencia(e.target.value)} maxLength={120} />
          </label>
        </div>
        <div className="cobro-resumen" aria-live="polite">
          {disponible > 0n && <label className="check"><input type="checkbox" checked={usarSaldo} onChange={e => setUsarSaldo(e.target.checked)} />Usar su saldo a favor ({$(disponible)})</label>}
          {t && !("error" in t) && t.saldoAFavor > 0n && <input type="hidden" name="saldoAFavor" value={importe(t.saldoAFavor)} />}
          {t && "error" in t ? <p className="alerta error">{t.error}</p>
            : !t ? <p className="ayuda">{desc === null ? "Revisá el descuento: pesos con hasta 2 decimales." : p.reservaId ? "Agregá al menos un servicio." : "Elegí al menos un producto."}</p>
            : <dl>
              <div><dt>Subtotal ({nombreAplicado})</dt><dd>{$(t.subtotal)}</dd></div>
              {t.descuento > 0n && <div><dt>Descuento</dt><dd>−{$(t.descuento)}</dd></div>}
              {anticipo > 0n && <div><dt>Seña ya cobrada</dt><dd>−{$(anticipo)}</dd></div>}
              {t.saldoAFavor > 0n && <div><dt>Saldo a favor</dt><dd>−{$(t.saldoAFavor)}</dd></div>}
              <div className="total"><dt>A cobrar</dt><dd>{$(t.aCobrar)}</dd></div>
            </dl>}
          {efectivoSinCaja && <p className="alerta aviso">La caja está cerrada: para cobrar en efectivo, abrila primero desde Caja.</p>}
        </div>
      </div>
    </section>

    <div className="acciones">
      <button name="enviar" value="cobrar" disabled={pendiente || aCobrar === null || (!dividir && !elegido && aCobrar > 0n)}>{textoBoton}</button>
      <button name="enviar" value="pendiente" className="secundario" disabled={pendiente || aCobrar === null}>Registrar sin cobrar</button>
    </div>
    {estado?.error && <p className="alerta error" role="alert">{estado.error}</p>}
  </form>;
}
