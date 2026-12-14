## Qué cambia

## Checklist antes de mergear a `main`

Mergear a `main` despliega (ver docs/22-despliegue-railway.md, «Antes de mergear a main»).

- [ ] CI en verde.
- [ ] Migraciones: si hay, corren sobre datos reales sin perder información (en producción no hay seed).
- [ ] Variables nuevas: están en `.railway/railway.ts` y en la tabla del doc 22, y los secretos se cargaron a mano en Railway.
- [ ] **Manual de uso** (`docs/manual/manual-usuario.md`): si cambia algo que ve el equipo (pantalla, botón, mensaje, paso o permiso), el manual está actualizado, con versión nueva, «Novedades» y capturas si cambió la pantalla. Si no cambia nada visible, marcar igual. Claude responde con el manual (doc 38): si queda atrasado, explica mal.
- [ ] Docs técnicos y decisiones (`docs/04-decisiones.md`) al día.
