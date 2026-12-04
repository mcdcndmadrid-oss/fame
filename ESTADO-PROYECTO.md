# Fame — descripción y estado del proyecto

*Actualizado el 20 de octubre de 2026.*

**Fame** es una aplicación web instalable (PWA) para organizar la comida de la familia: genera el menú semanal teniendo en cuenta el menú del colegio, guarda las recetas, controla lo que hay en casa y prepara la lista de la compra, con ayuda para comprar en Mercadona.

El nombre viene del asturiano *fame* («hambre»).

- **Dirección:** https://mcdcndmadrid-oss.github.io/fame/
- **Código:** carpeta `25. Menú` (se publica subiendo los archivos a mano al repositorio de GitHub Pages).

---

## 1. Qué hace

### Hoy
- Saludo según la hora y el menú del día en tres bloques: **cole**, **comida** y **cena**.
- Las recetas de los platos del día se despliegan al tocarlas (ingredientes y pasos).

### Menú
- Menú semanal con, por cada día, el menú escolar, la comida y la cena (primero, segundo y postre), diferenciados por color.
- En el móvil se ve día a día, con una tira L–D y cambio de día deslizando el dedo.
- Navegación entre semanas.
- **Generador automático** que respeta las reglas (ver *Reglas*). Si alguna es imposible de cumplir, la relaja y avisa de cuál y dónde.
- **Menú escolar:**
  - importación del PDF mensual del cole: guarda todas las semanas del mes, con primero, segundo, guarnición y postre;
  - categorías deducidas del nombre del plato, que se pueden corregir tocando su icono;
  - lectura de texto de una foto (OCR) como alternativa.
- Cambiar, quitar o intercambiar platos a mano; vista para imprimir.

### Recetas
- Lista de recetas agrupadas por categoría, con buscador y filtros.
- Al tocar una receta se abre en una ventana con ingredientes, pasos y enlace a la receta original.
- El botón redondo **+** despliega el formulario de receta nueva:
  - nombre, categoría, tipo de plato (1º, 2º o postre), tiempo (Rápido, Normal o Largo) y favorito;
  - ingredientes con cantidad y unidad separadas;
  - pasos de la receta.
- **Importar recetas** desde webs con datos estructurados (por ejemplo, Directo al Paladar), pegando el texto, o desde el móvil con *Compartir → Fame*.

### Reglas
- Mínimos y máximos por categoría y semana (p. ej. 2 de legumbre y 2 de pescado).
- No repetir un plato antes de N semanas.
- Qué días se come o se cena en casa, y qué platos lleva cada comida.
- **Criterios del menú** (activos por defecto, se pueden desactivar):
  - *La comida en casa se parece a la del cole* (preferencia).
  - *La cena complementa lo comido a mediodía* (regla): tras legumbre, pasta o arroz, verdura; carne, pescado y huevo se alternan, etc.
  - *Cenas rápidas* (preferencia).

### Despensa (antes «Inventario»)
- Lo que hay en casa, agrupado por **ubicación** (nevera, congelador, despensa) y dentro por **categoría**, o solo por categoría.
- Botones **− / +** para cambiar cantidades rápidamente; lo agotado sale tachado.
- El botón **+** despliega el alta, con tres formas de añadir:
  - a mano;
  - **escaneando el código de barras** (Open Food Facts);
  - **reconociendo los alimentos con una foto** (Gemini, a través del Worker).
- Catálogo único de alimentos: evita duplicados del tipo «tomate»/«tomates» entre recetas, despensa y compra.

### Compra
- Lista automática a partir del menú de la semana: suma el mismo ingrediente de varios platos y resta lo que ya hay en la despensa.
- Agrupada por secciones del súper; si un alimento está mal colocado se cambia y se recuerda.
- Progreso «X de N listos», casillas para marcar y añadidos a mano.
- **Compra online:**
  - **Mercadona:**
    - catálogo completo (unos 4.300 productos) según el código postal;
    - producto concreto elegido por alimento, compartido con toda la familia;
    - cálculo de envases (400 g de lentejas → 1 paquete de 1 kg) y total estimado;
    - **modo compra**, que recorre los pendientes uno a uno en el orden de la web de Mercadona.
  - **DIA:** enlace a la búsqueda de cada producto (también con modo compra).
  - **Lidl:** no se puede, porque su tienda online en España no vende alimentación.

### General
- Instalable en el móvil (PWA) y con funcionamiento sin conexión gracias a la caché de Firestore. Se actualiza sola.
- Diseño propio: verde oliva, tipografía Inter, iconos de línea y modo claro/oscuro con botón.
- Barra de navegación inferior en el móvil y cambio de pantalla deslizando el dedo.
- Inicio de sesión con Google.

---

## 2. Cómo está hecha

**Sin servidores propios.** Todo es gratuito o casi:

| Pieza | Para qué |
|---|---|
| **GitHub Pages** | Aloja la web (HTML, CSS y JavaScript sin compilar). |
| **Firebase** (Firestore + Auth con Google) | Datos de la familia y acceso. Caché local para funcionar sin conexión; las escrituras no bloquean la app. |
| **Cloudflare Worker** `fame-recetas` | Intermediario para lo que el navegador no puede hacer solo: descargar recetas de otras webs, llamar a Gemini con la clave guardada como secreto y leer el catálogo de Mercadona. |
| **Gemini** (Google AI Studio, clave gratuita) | Reconocimiento de alimentos en fotos. |
| **Open Food Facts** | Datos de productos por código de barras. |
| Librerías por CDN | pdf.js (PDF del cole), Tesseract.js (OCR), html5-qrcode (escáner). |

### Archivos

```
index.html            Estructura de todas las pantallas y ventanas
css/style.css         Sistema visual (colores, modo oscuro, móvil, impresión)
js/app.js             Interfaz y lógica de todas las pantallas
js/db.js              Acceso a Firestore
js/generator.js       Generador del menú semanal (reglas, preferencias, avisos)
js/escolar-pdf.js     Lectura del PDF del menú escolar
js/compra.js          Lista de la compra: secciones, unidades, agrupación
js/recetas.js         Interpretar recetas importadas (web o texto)
js/mercadona.js       Catálogo de Mercadona: caché, búsqueda, envases
js/firebase-config.js Configuración de Firebase
js/recetas-config.js  Dirección del Worker de Cloudflare
cloudflare/recetas-worker.js  Código del Worker (se pega a mano en Cloudflare)
sw.js                 Service worker (caché de la app; versión actual fame-v22)
manifest.json, icons/, favicon.svg   Instalación como app
data/platos-seed.json Platos de ejemplo
```

### Datos en Firestore

| Colección | Contenido |
|---|---|
| `platos` | Recetas: nombre, categoría, tipo de plato, tiempo, favorito, ingredientes (alimento, cantidad, unidad), pasos y fuente. |
| `menus/{lunes}` | Menú de cada semana (por día: comida y cena) y menú escolar de esa semana. |
| `alimentos` | Catálogo único de alimentos, con su sección del súper y el producto de Mercadona elegido. |
| `inventario` | Productos de la despensa: cantidad, unidad, ubicación y detalle. |
| `listasCompra/{lunes}` | Lo marcado como comprado y los añadidos a mano de cada semana. |
| `config/restricciones` | Reglas del generador y criterios del menú. |

En el propio móvil, `localStorage` guarda solo preferencias: tema, agrupación de la despensa, supermercado y código postal elegidos y el catálogo de Mercadona durante una semana.

### Worker de Cloudflare

Versión desplegada y en el código: **2026-09-30**. Se puede consultar en `/version`.

**Domus ya no usa este Worker** (desde el 01/12/2026): tiene su propio Worker en su cuenta de Cloudflare (`29. Domus/worker/domus-worker.js`), que lee el Firestore de Fame con una cuenta de servicio de solo lectura. Las rutas de Domus y del bot de Telegram que se habían añadido aquí se han quitado sin llegar a desplegarse.

| Ruta | Función |
|---|---|
| `GET /?url=…` | Devuelve solo los datos de una receta de otra web. |
| `POST /reconocer` | Envía la foto a Gemini. Prueba primero los modelos rápidos, con límites de tiempo, y pasa a otro si uno está saturado. |
| `GET /mercadona/almacen?cp=…` | Almacén de Mercadona que corresponde a un código postal. |
| `GET /mercadona/categorias?wh=…` | Lista de categorías del catálogo. |
| `GET /mercadona/productos?wh=…&ids=…` | Productos de esas categorías, solo con los datos necesarios. |
Solo atiende peticiones de la app (y de `localhost:3000` para pruebas). La clave de Gemini está en el secreto `GEMINI_API_KEY`.

**Ojo para Domus:** el Worker de Domus lleva una **copia de `js/compra.js`** para calcular la compra igual que Fame. Si cambia `compra.js`, hay que copiar los cambios al final de `29. Domus/worker/domus-worker.js`.

**Para Domus hace falta** una cuenta de servicio de **solo lectura** en este proyecto de Firebase (`domus-lector`, rol *Visualizador de Cloud Datastore*). Los pasos están en `29. Domus/ESTADO-PROYECTO.md` → *Worker de Domus*.

---

## 3. Cómo se publica un cambio

1. Subir a GitHub los archivos modificados (a mano).
2. Si cambia algo de la app, subir también `sw.js` con la versión de caché aumentada, para que los móviles se actualicen solos.
3. Si cambia `cloudflare/recetas-worker.js`, pegarlo **entero** en el editor del Worker y pulsar **Deploy**. Comprobar en `/version` que la versión es la nueva.

Para probar en local: `iniciar-servidor.bat`, o la configuración `fame-dev-python` de `.claude/launch.json`. En la red actual `npx serve` puede quedarse colgado porque falla el certificado de npm.

---

## 4. Estado

### Funciona y está publicado
- Todas las pantallas descritas en el apartado 1.
- Rediseño visual, modo claro/oscuro, iconos nuevos, navegación deslizando.
- Generador con criterios de cole, cena complementaria y cenas rápidas. El historial sale de los menús guardados, así que regenerar ya no penaliza los platos descartados.
- Lectura del PDF del cole de **septiembre y octubre de 2026**, incluido el formato con códigos de alérgenos.
- Mercadona: catálogo, elección de producto, envases, total y modo compra.
- Worker actualizado (2026-09-30).

### Pendiente de comprobar en uso real
- **Reconocimiento con foto:** la versión rápida del Worker se probó con respuestas simuladas. Falta repetir la prueba con fotos reales para medir tiempos y aciertos; antes tardaba entre 14 y 82 s.
- **Mercadona:**
  - que los productos propuestos sean los que se compran de verdad;
  - que el modo compra resulte cómodo con la app de Mercadona en el móvil.
- **Icono en Android:** la app ya instalada sigue mostrando el icono antiguo. Hay que desinstalarla y volver a instalarla (y, si no basta, borrar los datos del sitio en Chrome).

### Limitaciones conocidas
- **Mercadona** se basa en la API interna de su web, que no está documentada: si la cambian, habrá que ajustar el Worker. Añadir al carro sigue siendo manual, producto a producto.
- **DIA** solo tiene enlaces de búsqueda: no hay catálogo, precios ni total.
- **Gemini gratuito** puede saturarse en horas punta. Con la clave gratuita, Google puede usar las fotos para mejorar sus modelos.
- **PDF del cole:** el lector está ajustado al formato de su proveedor (Basal). Un formato muy distinto puede necesitar ajustes.
- **Tabla de complementos de la cena:** está fijada en el código; no se puede editar desde la app.
- **Unidades:** en algunas conversiones (p. ej. «4 lomos» frente a bandejas en gramos) la app propone 1 envase y pide revisarlo.

### Ideas para siguientes pasos
- **Mercadona:** marcador del navegador para crear de golpe una lista de la compra en la cuenta de Mercadona, que luego aparece también en su app.
- **Tabla de complementos de la cena:** hacerla editable desde Reglas.
- **DIA:** ampliarlo como Mercadona, con productos, precios y total.
- **Despensa:** descontar automáticamente lo usado en las recetas del menú.

### Limpieza opcional
- En GitHub sobran los iconos antiguos `icons/icon-192.png`, `icons/icon-512.png` e `icons/icon-maskable-512.png`.
- La carpeta local `25. Menú - rediseño` ya no se usa.
