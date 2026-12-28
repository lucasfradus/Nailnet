# NailNet: guía para Claude

La documentación funcional está en `docs/` (un archivo numerado por tema) y el índice general en
`README.md`.

## Grafo del código (graphify)

Hay un único grafo, siempre de `main`, en una carpeta aparte: `C:/Users/lucas/Nailnet-wt/_grafo`.
Es un worktree sin rama: no se edita ni se commitea nada ahí. No generar grafos en el checkout
principal ni en otros worktrees, porque quedan viejos enseguida.

Si la carpeta o el comando `graphify` no existen en esta máquina, usar grep y seguir.

### Cuándo usarlo

Para preguntas de estructura sobre código que ya está en `main`:

```bash
graphify callers NOMBRE --depth 3 --graph C:/Users/lucas/Nailnet-wt/_grafo/graphify-out/graph.json
graphify callees NOMBRE --graph C:/Users/lucas/Nailnet-wt/_grafo/graphify-out/graph.json
graphify cycles --graph C:/Users/lucas/Nailnet-wt/_grafo/graphify-out/graph.json
```

- `callers`: quién usa una función, en cadena. Sirve para ver qué se rompe si cambia.
- `callees`: qué usa una función.
- `cycles`: dependencias circulares entre archivos.

### Cuándo usar grep

- **Tests:** `graphify tests` dice que no hay tests cuando sí los hay (pasa con `pagarLiquidacion`).
- **Cambios sin mergear:** el grafo solo conoce `main`. Los números de línea también son de `main`.
- **Textos, configuración, documentos y migraciones SQL:** buscarlos siempre con grep.
- **Antes de borrar o cambiar la firma de una función:** confirmar los usos con grep; el grafo puede
  omitir alguno.

Evitar `graphify query` con preguntas abiertas: devuelve cientos de nodos con mucho ruido.

### Cómo actualizarlo

Antes de usarlo, ver si `main` avanzó:

```bash
git -C C:/Users/lucas/Nailnet-wt/_grafo fetch origin
git -C C:/Users/lucas/Nailnet-wt/_grafo rev-parse HEAD origin/main
```

Si los dos commits son iguales, ya está al día. Si no, actualizarlo (menos de un minuto, sin gastar
tokens):

```bash
git -C C:/Users/lucas/Nailnet-wt/_grafo checkout --detach origin/main
graphify update C:/Users/lucas/Nailnet-wt/_grafo --force
```

`--force` hace falta porque, si se borró código, graphify se niega a reemplazar el grafo por uno más
chico.

No instalar los hooks de git de graphify ni correr `graphify claude install`.
