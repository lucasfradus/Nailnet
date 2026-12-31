"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { accionBuscarFichas, type Ficha } from "../../recepcion/acciones";

/**
 * Cliente del turno: busca mientras se escribe (nombre, teléfono o email) y se elige con un click o con
 * flechas + Enter. Antes era un formulario GET con «Buscar» y links: había que apretar el botón y
 * recargar la pantalla en cada intento, y el click en el resultado no siempre llegaba.
 */
export function BuscarCliente({ base, ruta = "/agenda/nuevo" }: {
  /** URL de la pantalla sin `cliente`; se le agrega el cliente elegido. */
  base: string;
  /** Pantalla que recibe `?cliente=`. */
  ruta?: string;
}) {
  const router = useRouter();
  const [texto, setTexto] = useState("");
  const [resultado, setResultado] = useState<{ q: string; lista: Ficha[] } | null>(null);
  const [activo, setActivo] = useState(0);
  const [eligiendo, iniciar] = useTransition();
  const ultimo = useRef(0);
  const q = texto.trim();

  useEffect(() => {
    if (q.length < 3) return;
    const n = ++ultimo.current;
    const t = setTimeout(async () => {
      const lista = await accionBuscarFichas(q);
      if (n !== ultimo.current) return;
      setResultado({ q, lista }); setActivo(0);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const lista = q.length >= 3 && resultado?.q === q ? resultado.lista : null;

  const elegir = (f: Ficha) => {
    const u = new URLSearchParams(base); u.set("cliente", f.id);
    iniciar(() => router.replace(`${ruta}?${u}`, { scroll: false }));
  };
  const teclas = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!lista?.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActivo(a => Math.max(0, Math.min(lista.length - 1, a + (e.key === "ArrowDown" ? 1 : -1)))); }
    else if (e.key === "Enter") { e.preventDefault(); if (lista[activo]) elegir(lista[activo]); }
  };

  return <div className="buscar-cliente" aria-busy={eligiendo}>
    <input type="search" role="combobox" aria-expanded={!!lista?.length} aria-controls="clientes-encontrados" aria-autocomplete="list"
      aria-activedescendant={lista?.[activo] ? `cliente-${lista[activo].id}` : undefined}
      value={texto} onChange={e => setTexto(e.target.value)} onKeyDown={teclas}
      placeholder="Nombre, teléfono o email" aria-label="Buscar cliente" autoComplete="off" maxLength={80} />
    {q.length > 0 && q.length < 3 && <p className="ayuda">Escribí al menos 3 letras o números.</p>}
    {lista && (lista.length ? <ul id="clientes-encontrados" role="listbox" className="lista candidatos">{lista.map((c, n) => <li key={c.id} role="presentation">
      <button type="button" role="option" id={`cliente-${c.id}`} aria-selected={n === activo} className="candidato" disabled={eligiendo}
        onMouseEnter={() => setActivo(n)} onClick={() => elegir(c)}>
        <strong>{[c.nombre, c.apellido].filter(Boolean).join(" ")}</strong>
        <small>{[c.telefono, c.email].filter(Boolean).join(" · ")}</small>
      </button>
    </li>)}</ul> : <p className="ayuda">Sin resultados en tus sedes. Si ya es cliente de otra sede, vinculala desde Clientes; si no, creala abajo.</p>)}
  </div>;
}
