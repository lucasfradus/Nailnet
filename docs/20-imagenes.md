# Imágenes de servicios, profesionales y sedes · 2026-10-05

Fotos para el portal: una imagen por servicio, una foto por profesional y una portada por sede, subidas desde el backoffice. Migraciones `202610050011_imagenes` y `202701100010_portada_sede`.

## Almacenamiento

Las imágenes se guardan en PostgreSQL (tabla `Imagen`, columna `bytea`), no en un bucket. Para un piloto con decenas de imágenes alcanza, entra en el backup de la base y no suma infraestructura ni costos. Si el volumen crece, se puede pasar a un bucket (S3, R2 o Railway) cambiando solo `imagenes.ts` y la ruta pública: el portal recibe URLs y no sabe dónde viven.

- **Siempre procesadas:** se guarda la versión ya convertida, nunca el archivo original.
- **Inmutables:** reemplazar crea otra fila y borra la anterior en la misma transacción. Así el id sirve de clave de caché.
- **Reglas en la base:** `CHECK` de tipo (`image/webp`), dimensiones, tamaño (2 MB máximo) y formato del hash.
- **Referencias:** `Servicio.imagenId`, `Profesional.fotoId` y `Sede.portadaId`, con FK compuesta por organización: no se puede apuntar a una imagen de otra organización.

## Procesamiento (`packages/database/src/imagenes.ts`, con sharp)

- **Entrada:** JPG, PNG, WebP o AVIF de hasta 8 MB y 50 megapíxeles. Se decodifica de verdad: un archivo que no es imagen, un SVG o un GIF se rechaza aunque la extensión diga otra cosa.
- **Servicio:** hasta 1200 px de lado, sin recorte ni agrandar; el portal encuadra.
- **Retrato:** cuadrado de 600 px tomado desde arriba, donde suele estar la cara. La estrategia «attention» de sharp se descartó: en la demo eligió la ropa y cortó la cabeza.
- **Portada de sede:** hasta 1600 px de ancho; una foto más alta que 4:3 se recorta al centro. Empieza en calidad 78 y baja (70, 62, 54) hasta pesar 250 KB o menos; si ni así entra, queda la más liviana.
- **Salida:** WebP calidad 80 (salvo la portada), con orientación corregida y **sin metadatos**.
- **Versiones reducidas (`?w=96|320|640|1080`):** la ruta pública entrega la imagen achicada (WebP calidad 75, sin agrandar) para miniaturas y tarjetas; sin `w`, la guardada. 1080 es para la portada en celulares de pantalla densa. Lista cerrada de anchos y caché en memoria acotado (300 entradas de pocos KB). La miniatura de 36 px del catálogo baja de ~30 KB a ~1,2 KB; las tarjetas del portal piden 640 px, los avatares 96 y el resto 320. EXIF puede traer la ubicación GPS de quien sacó la foto, y la imagen se publica. En la demo quedan entre 15 y 120 KB.

## Permisos

| Operación | Quién |
|---|---|
| Imagen de servicio global (la general) | `catalogo:administrar` (master), igual que editar el servicio |
| Imagen de un servicio global en una sede (D23, doc 37) | `catalogo:sede` sobre esa sede (admin de sede, franquiciado, master). Solo cambia lo que se ve ahí |
| Imagen de un servicio propio de una sede | `catalogo:sede` sobre su sede, igual que editar el servicio |
| Portada de sede | `sede:administrar` sobre esa sede (admin de sede, franquiciado, master), igual que el resto de «Datos de la sede» |
| Foto de profesional | `profesional:administrar` sobre alguna sede del profesional (admin de sede, franquiciado, master), igual que editar sus datos |

Cada cambio queda auditado (`catalogo.servicio.imagen`, `catalogo.sede.imagen`, `profesional.foto`, `sede.portada` y sus variantes `.quitar`).

**Imagen por sede.** `ServicioSede.imagenId` (null = hereda la del servicio). Se ve la de la sede si la hay y, si no, la general: en el portal (`serviciosPublicos`), en el estado de la reserva, en «Mis turnos» de la clienta (`imagenesPropias`/`imagenEnSede`, `imagen-sede.ts`) y en la tabla del catálogo de la sede. Quitarla vuelve a la general. Cambiar la general no toca las de las sedes.

## Backoffice

- **Catálogo:** la tabla de servicios muestra la miniatura de cada uno; si falta, un atajo «+ Subir imagen» lleva a la sección Imagen de la ficha del servicio (nombre del servicio → ficha). Solo para quien administra el catálogo (master). Con una sede elegida, «Editar» en la fila abre también **Imagen en {sede}**: quien tiene `catalogo:sede` sube, reemplaza o quita la imagen de esa sede.
- **Profesional:** en su ficha, foto redonda con las mismas acciones.
- **Sede:** Configuración → Sedes → Resumen → Datos de la sede → **Foto del portal**, con vista previa, reemplazar y quitar.
- **Límite de subida:** las Server Actions admiten cuerpos de hasta 9 MB (`experimental.serverActions.bodySizeLimit`).

## API pública

- `GET /api/public/v1/imagenes/{id}`: `image/webp`, `Cache-Control: public, max-age=31536000, immutable`, `ETag` con el SHA-256 (responde 304 a `If-None-Match`), `Cross-Origin-Resource-Policy: cross-origin` y una CSP que impide interpretarla como documento.
- **Qué se sirve:** solo una imagen en uso por un servicio, una sede (portada, o imagen propia de un servicio) o un profesional de una organización activa. Cualquier otro caso responde 404 `no-store`, sin distinguir el motivo.
- **Contrato:**
  - `ServicioPublico` suma `descripcion` e `imagenUrl`.
  - `ProfesionalPublico` suma `fotoUrl`.
  - `SedePublica` suma `portadaUrl` (null: la general).
  - Los ítems de `ReservaPublicaEstado` suman `imagenUrl` y `fotoUrl`.
  - Las URLs son rutas relativas al origen de la API; el portal les agrega `VITE_API_URL`.

## Portal

Portada en el primer paso y tarjetas de servicio con foto y descripción (lista en móvil, dos columnas en escritorio). Los profesionales aparecen con su retrato, y «Cualquier profesional» muestra las caras del equipo. El resumen lleva la foto del servicio y el comprobante final incluye foto del servicio y del profesional. Sin imagen, o si no carga, se muestra un fondo con la inicial. Las imágenes cargan en diferido (`loading="lazy"`).

### Portada por sede · 2026-12-29

- **Cuál se ve:** en el paso de servicios (el inicio, con una sola sede o entrando por el link de una), la de la sede. Sin portada propia, o si no carga, la general. La lista de sedes muestra siempre la general.
- **Portada general:** `apps/booking/public/portada.webp` (1600 px), `portada-1080.webp` y `portada-640.webp`. Desde el 2026-12-29 es el frente del local, foto provista por Sicurella. Para cambiarla hay que reemplazar los tres archivos. La vista previa al compartir el link (`og-image.jpg`) usa la misma foto y es un archivo aparte; al cambiarla, subir el `?v=` en `index.html`.
- **Encuadre:** hacia arriba (`object-position: 50% 12%`), porque abajo va el texto. La vista previa del backoffice usa el mismo.
- **Carga:** `srcset` con 640, 1080 y 1600 px (`portada.tsx`): un celular baja la chica. Mientras no se saben las sedes no se pide ninguna, para no bajar la general y enseguida la de la sede.
- **Compatibilidad:** un portal nuevo contra una API sin `portadaUrl` muestra la general.

## Demo

`packages/database/prisma/demo-imagenes/` tiene fotos de stock de Pexels; las fuentes están en `CREDITOS.md`. Las personas retratadas no son profesionales reales de la marca: reemplazarlas antes de un piloto. El seed las sube con el mismo procesamiento, solo a servicios y profesionales demo sin imagen, y completa las descripciones vacías.

## Verificación

- **`npm run test:database`:** 111 tests. `imagenes.test.ts` cubre:
  - EXIF con GPS eliminado, tamaños y retrato cuadrado;
  - rechazo de SVG, GIF, texto, archivo vacío y más de 8 MB;
  - permisos por rol, sede y organización;
  - reemplazo y borrado de la anterior, y huérfana no servida;
  - contrato público y organización inactiva.
- **Backoffice en Chrome:** login, subir y reemplazar una foto (la anterior pasa a 404) y un archivo inválido con su mensaje.
- **Portal en Chrome:** a 390 y 1280 px, todas las imágenes cargan y no hay scroll horizontal.
