import {
  watchAuth,
  login,
  logout,
  listarPlatos,
  guardarPlato,
  borrarPlato,
  obtenerRestricciones,
  guardarRestricciones,
  obtenerMenu,
  guardarMenu,
  listarInventario,
  guardarItemInventario,
  borrarItemInventario,
  listarAlimentos,
  guardarAlimento,
  obtenerFoto,
  guardarFoto,
  borrarFoto,
  obtenerListaCompra,
  guardarListaCompra,
} from "./db.js";
import {
  generarMenu,
  regenerarPlato,
  DIAS,
  COMIDAS,
  CURSOS,
  CURSO_POR_CATEGORIA,
  ESTRUCTURA_POR_DEFECTO,
  CRITERIOS_POR_DEFECTO,
  cursoDePlato,
  comidaVacia,
} from "./generator.js";
import {
  DIAS_ESCOLAR,
  extraerPaginasPDF,
  parsearMenuEscolar,
  estructurarLineas,
  categorizarPlato,
  categorizarPostre,
} from "./escolar-pdf.js";
import { SECCIONES, agruparCompra, formatearCantidades, seccionPorNombre } from "./compra.js";
import { desdeSchemaOrg, desdeTexto, parsearIngredienteTexto } from "./recetas.js";
import { RECETAS_PROXY_URL } from "./recetas-config.js";
import {
  almacenDeCodigoPostal,
  cargarCatalogo,
  buscarProductos,
  envasesNecesarios,
  formatoProducto,
  precioReferencia,
  urlProducto,
  urlFoto,
  euros,
  textoFalta,
} from "./mercadona.js";

const DIA_LABEL = {
  lunes: "Lunes",
  martes: "Martes",
  miercoles: "Miércoles",
  jueves: "Jueves",
  viernes: "Viernes",
  sabado: "Sábado",
  domingo: "Domingo",
};

const CATEGORIA_LABEL = {
  legumbre: "Legumbre",
  pescado: "Pescado",
  carne: "Carne",
  pasta: "Pasta",
  arroz: "Arroz",
  verdura: "Verdura",
  huevo: "Huevo",
  ensalada: "Ensalada",
  otro: "Otro",
  fruta: "Fruta",
  lacteo: "Lácteo",
  postre: "Dulce",
};

const CATEGORIA_ICONO = {
  legumbre: "🫘",
  pescado: "🐟",
  carne: "🥩",
  pasta: "🍝",
  arroz: "🍚",
  verdura: "🥦",
  huevo: "🥚",
  ensalada: "🥗",
  otro: "🍽️",
  fruta: "🍎",
  lacteo: "🥛",
  postre: "🍮",
};

const CATEGORIAS_POSTRE = ["fruta", "lacteo", "postre"];

const CURSO_LABEL = { primero: "1º", segundo: "2º", postre: "Postre" };
const CURSO_NOMBRE = { primero: "Primero", segundo: "Segundo", postre: "Postre" };

function categoriaTexto(categoria) {
  return `${CATEGORIA_ICONO[categoria] || ""} ${CATEGORIA_LABEL[categoria] || categoria}`.trim();
}

function catBadge(categoria) {
  return `<span class="cat-badge" data-cat="${categoria}">${categoriaTexto(categoria)}</span>`;
}

let platosCache = [];
let restriccionesCache = null;
let menuActualDias = null; // { lunes: { comida: [platoId,...], cena: [...] }, ... }
let filtroCategoriaActiva = "";
let inventarioCache = [];
let alimentosCache = [];
let agruparInventario = (() => {
  try { return localStorage.getItem("fame-agrupar-inventario") || "ubicacion"; } catch (e) { return "ubicacion"; }
})();
let html5QrScanner = null;
// Tablet en horizontal (p. ej. la del kiosko, ~1100×680): mismo criterio que
// el bloque "Tablet apaisada" de style.css.
const TABLET_APAISADA = matchMedia("(orientation: landscape) and (min-width: 900px) and (max-width: 1400px) and (max-height: 820px)");
let compraSemanaId = null;
let compraUsos = [];
let compraDoc = { marcados: {}, extras: [] };

const UBICACION_LABEL = { nevera: "🧊 Nevera", congelador: "🧊❄️ Congelador", despensa: "🥫 Despensa" };

// ---------- utilidades de fecha ----------

// Fecha local (no UTC): con toISOString() la medianoche en España caía en el
// día anterior y el "lunes" de la semana se guardaba como domingo.
function toISO(date) {
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${mm}-${dd}`;
}

function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function sumarDias(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

function mondayOf(date) {
  const d = new Date(date);
  const day = d.getDay(); // 0 = domingo
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function diaKeyFromDate(date) {
  const idx = (date.getDay() + 6) % 7; // lunes=0 ... domingo=6
  return DIAS[idx];
}

function diasVacios() {
  const out = {};
  for (const dia of DIAS) out[dia] = { comida: comidaVacia(), cena: comidaVacia() };
  return out;
}

function idsDeComida(comida) {
  return CURSOS.map((c) => comida?.[c]).filter(Boolean);
}

// Formatos antiguos de una comida: un id suelto o una lista de ids. Cada
// plato se coloca en el hueco de su curso (1º, 2º o postre); si ya está
// ocupado, en el primero libre.
// ---------- variaciones de una receta ----------
//
// Una receta con variaciones ("Arroz blanco" → "con pollo", "con atún") se usa
// en el menú como varias: cada una se guarda con el id "receta~variación".
// Las recetas que se agruparon como variaciones de otra guardan su id antiguo
// en "alias" de la receta base, para que los menús ya guardados sigan valiendo.
const SEP_VARIANTE = "~";

function nombreConVariante(base, v) {
  return `${base.nombre} ${v.nombre}`.replace(/\s+/g, " ").trim();
}

function platoConVariante(base, v) {
  return {
    ...base,
    id: base.id + SEP_VARIANTE + v.id,
    base: base.id,
    varianteNombre: v.nombre,
    nombre: nombreConVariante(base, v),
    categoria: v.categoria || base.categoria,
    curso: cursoDePlato(base),
    ingredientes: [...(base.ingredientes || []), ...(v.ingredientes || [])],
    notaVariante: v.nota || "",
    variantes: undefined,
  };
}

// La receta (o la variación) que corresponde a un id guardado en un menú.
function platoDeId(id) {
  if (!id) return null;
  const [baseId, varId] = String(id).split(SEP_VARIANTE);
  const base = platosCache.find((p) => p.id === baseId);
  if (!base) {
    const destino = platosCache.find((p) => p.alias?.[id]);
    return destino ? platoDeId(destino.id + SEP_VARIANTE + destino.alias[id]) : null;
  }
  if (!varId && base.alias?.[id] && base.variantes?.length) return platoDeId(base.id + SEP_VARIANTE + base.alias[id]);
  if (!varId) return base;
  const v = (base.variantes || []).find((x) => x.id === varId);
  return v ? platoConVariante(base, v) : base;
}

// Lo que se puede poner en el menú: cada variación como una receta y las
// recetas sin variaciones tal cual.
function platosParaMenu() {
  return platosCache.flatMap((p) => (p.variantes?.length ? p.variantes.map((v) => platoConVariante(p, v)) : [p]));
}

function nuevoIdVariante() {
  return Math.random().toString(36).slice(2, 8);
}

// ---------- fotos de recetas ----------

const fotosCache = new Map(); // id de receta -> promesa con la imagen (data URL) o null

function fotoHTML(plato, clase) {
  if (!plato) return "";
  const id = plato.base || plato.id;
  if (plato.fotoPropia) return `<img class="${clase}" data-foto-plato="${escapeHTML(id)}" alt="" />`;
  if (plato.fotoUrl) return `<img class="${clase}" src="${escapeHTML(plato.fotoUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />`;
  return "";
}

// Si la descarga falla no se recuerda el fallo: se reintenta la próxima vez.
function fotoDeReceta(id) {
  if (!fotosCache.has(id)) {
    const promesa = obtenerFoto(id).catch(() => null);
    fotosCache.set(id, promesa);
    promesa.then((datos) => !datos && fotosCache.get(id) === promesa && fotosCache.delete(id));
  }
  return fotosCache.get(id);
}

// Rellena las fotos propias de un trozo de página (todas a la vez).
async function cargarFotos(contenedor) {
  await Promise.all(
    [...contenedor.querySelectorAll("img[data-foto-plato]:not([src])")].map(async (img) => {
      const id = img.dataset.fotoPlato;
      const datos = await fotoDeReceta(id);
      if (!datos) return img.remove();
      img.src = datos;
    })
  );
}

function normalizarComida(valor) {
  const out = comidaVacia();
  if (!valor) return out;
  if (!Array.isArray(valor) && typeof valor === "object") {
    for (const c of CURSOS) out[c] = valor[c] || null;
    return out;
  }
  for (const id of Array.isArray(valor) ? valor : [valor]) {
    const curso = cursoDePlato(platoDeId(id));
    const hueco = out[curso] == null ? curso : CURSOS.find((c) => out[c] == null);
    if (hueco) out[hueco] = id;
  }
  return out;
}

function normalizarDias(dias) {
  const out = diasVacios();
  for (const dia of DIAS) {
    for (const comida of COMIDAS) out[dia][comida] = normalizarComida(dias?.[dia]?.[comida]);
  }
  return out;
}

// Las semanas guardadas antes de corregir toISO() tienen como id el domingo
// anterior al lunes; si no hay nada con el id correcto, se busca ahí.
async function obtenerMenuNormalizado(semanaId) {
  const menu = (await obtenerMenu(semanaId)) || (await obtenerMenu(sumarDias(semanaId, -1)));
  if (!menu) return null;
  return { ...menu, dias: normalizarDias(menu.dias) };
}

// Migra restricciones guardadas con el esquema anterior (fuera/soloCena/
// soloComida por día, y legumbresPorSemana/pescadoPorSemana/carneRojaPorSemana
// como campos fijos) al esquema actual (ticks comida/cena por día + lista
// de reglas por categoría).
function migrarRestricciones(cfg) {
  if (!cfg) return restriccionesPorDefecto();
  const out = { ...cfg };

  const diasEspeciales = {};
  for (const dia of DIAS) {
    const flags = cfg.diasEspeciales?.[dia];
    if (!flags) {
      diasEspeciales[dia] = { comida: true, cena: true };
    } else if ("comida" in flags || "cena" in flags) {
      diasEspeciales[dia] = { comida: flags.comida !== false, cena: flags.cena !== false };
    } else {
      diasEspeciales[dia] = {
        comida: !flags.fuera && !flags.soloCena,
        cena: !flags.fuera && !flags.soloComida,
      };
    }
  }
  out.diasEspeciales = diasEspeciales;

  if (!cfg.reglasCategoria) {
    const reglas = [];
    if (cfg.legumbresPorSemana) reglas.push({ categoria: "legumbre", minPorSemana: cfg.legumbresPorSemana, maxPorSemana: "" });
    if (cfg.pescadoPorSemana) reglas.push({ categoria: "pescado", minPorSemana: cfg.pescadoPorSemana, maxPorSemana: "" });
    if (cfg.carneRojaPorSemana) reglas.push({ categoria: "carne", minPorSemana: 0, maxPorSemana: cfg.carneRojaPorSemana });
    out.reglasCategoria = reglas.length ? reglas : restriccionesPorDefecto().reglasCategoria;
  }

  out.semanasSinRepetir = cfg.semanasSinRepetir ?? 3;
  out.estructura = {
    comida: { ...ESTRUCTURA_POR_DEFECTO.comida, ...cfg.estructura?.comida },
    cena: { ...ESTRUCTURA_POR_DEFECTO.cena, ...cfg.estructura?.cena },
  };
  out.criterios = { ...CRITERIOS_POR_DEFECTO, ...cfg.criterios };
  return out;
}

// ---------- catálogo de alimentos (evita duplicados tipo "garbanzos" / "Garbanzo") ----------

function normalizarNombreAlimento(str) {
  return (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // quitar acentos
    .trim()
    .replace(/\s+/g, " ");
}

function distanciaLevenshtein(a, b) {
  const filas = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) filas[i][0] = i;
  for (let j = 0; j <= b.length; j++) filas[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      filas[i][j] =
        a[i - 1] === b[j - 1]
          ? filas[i - 1][j - 1]
          : 1 + Math.min(filas[i - 1][j], filas[i][j - 1], filas[i - 1][j - 1]);
    }
  }
  return filas[a.length][b.length];
}

// Resuelve un texto escrito a mano contra el catálogo de "alimentos": si ya
// existe uno prácticamente igual lo reutiliza sin preguntar; si hay uno
// parecido (singular/plural, una letra distinta...) pide confirmación antes
// de crear un duplicado; si no hay nada parecido, crea uno nuevo.
async function resolverAlimento(textoOriginal) {
  const texto = (textoOriginal || "").trim();
  if (!texto) return null;
  const norm = normalizarNombreAlimento(texto);

  const exacto = alimentosCache.find((a) => normalizarNombreAlimento(a.nombre) === norm);
  if (exacto) return exacto;

  let mejor = null;
  let mejorDist = Infinity;
  for (const a of alimentosCache) {
    const d = distanciaLevenshtein(norm, normalizarNombreAlimento(a.nombre));
    if (d < mejorDist) {
      mejorDist = d;
      mejor = a;
    }
  }
  const umbral = norm.length <= 4 ? 1 : 2;
  if (mejor && mejorDist <= umbral) {
    const usarExistente = await confirmDialog(
      `"${texto}" no está tal cual en tu catálogo de alimentos, pero es muy parecido a "${mejor.nombre}" (ya existe). Confirmar = usar "${mejor.nombre}". Cancelar = crear "${texto}" como alimento nuevo.`
    );
    if (usarExistente) return mejor;
  }

  const id = await guardarAlimento({ nombre: texto });
  const nuevo = { id, nombre: texto };
  alimentosCache.push(nuevo);
  return nuevo;
}

function buildAlimentosConocidos() {
  const datalist = document.getElementById("alimentos-conocidos");
  if (!datalist) return;
  datalist.innerHTML = alimentosCache.map((a) => `<option value="${a.nombre}"></option>`).join("");
}

// Los platos guardados con la versión anterior de la app tenían los
// ingredientes como texto libre ("garbanzos 400 g") en vez de campos
// separados. Se parsean sobre la marcha para poder mostrarlos/editarlos.
function parsearIngredienteLibre(texto) {
  const m = texto.trim().match(/^(.*?)(?:\s+([\d.,]+)\s*([a-zA-Záéíóúñ]*))?$/);
  if (!m) return { nombre: texto.trim(), cantidad: null, unidad: "" };
  const [, nombre, cantidad, unidad] = m;
  return {
    nombre: (nombre || texto).trim(),
    cantidad: cantidad ? Number(cantidad.replace(",", ".")) : null,
    unidad: (unidad || "").trim(),
  };
}

function normalizarIngrediente(item) {
  if (typeof item === "string") return parsearIngredienteLibre(item);
  return { nombre: item.nombre || "", cantidad: item.cantidad ?? null, unidad: item.unidad || "" };
}

function formatearIngrediente(item) {
  const { nombre, cantidad, unidad } = normalizarIngrediente(item);
  const cantidadTexto = cantidad != null ? `${cantidad}${unidad ? " " + unidad : ""}` : unidad;
  return cantidadTexto ? `${nombre} — ${cantidadTexto}` : nombre;
}

// ---------- toasts y modal de confirmación ----------

function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

function confirmDialog(message) {
  return new Promise((resolve) => {
    const modal = document.getElementById("confirm-modal");
    const btnYes = document.getElementById("confirm-modal-yes");
    const btnNo = document.getElementById("confirm-modal-no");
    document.getElementById("confirm-modal-message").textContent = message;
    modal.hidden = false;

    function cleanup(result) {
      modal.hidden = true;
      btnYes.removeEventListener("click", onYes);
      btnNo.removeEventListener("click", onNo);
      resolve(result);
    }
    function onYes() { cleanup(true); }
    function onNo() { cleanup(false); }
    btnYes.addEventListener("click", onYes);
    btnNo.addEventListener("click", onNo);
  });
}

// ---------- tabs ----------

function initTabs() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = true));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).hidden = false;
      if (btn.dataset.tab === "hoy") renderHoy();
      if (btn.dataset.tab === "menu") renderMenuTab();
      if (btn.dataset.tab === "compra") recalcularCompra();
    });
  });
}

// ---------- auth ----------

function initAuth() {
  const btnLogin = document.getElementById("btn-login");
  const btnLogout = document.getElementById("btn-logout");
  const userInfo = document.getElementById("user-info");
  const signedOutMsg = document.getElementById("signed-out-msg");
  const nav = document.querySelector(".tabs");

  btnLogin.addEventListener("click", () => login().catch((e) => showToast("Error al entrar: " + e.message, "error")));
  btnLogout.addEventListener("click", () => logout());

  watchAuth(async (user) => {
    if (user) {
      btnLogin.hidden = true;
      btnLogout.hidden = false;
      userInfo.hidden = false;
      userInfo.textContent = user.displayName || user.email;
      signedOutMsg.hidden = true;
      nav.hidden = false;
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.hidden = p.id !== "tab-hoy";
      });

      await cargarDatos();
      renderHoy();
      renderPlatosList();
      renderConfigForm();
      renderInventarioList();
      buildAlimentosConocidos();
      recetaCompartida();
    } else {
      btnLogin.hidden = false;
      btnLogout.hidden = true;
      userInfo.hidden = true;
      signedOutMsg.hidden = false;
      nav.hidden = true;
      document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = true));
    }
  });
}

async function cargarDatos() {
  platosCache = await listarPlatos();
  restriccionesCache = migrarRestricciones(await obtenerRestricciones());
  inventarioCache = await listarInventario();
  alimentosCache = await listarAlimentos();
}

function restriccionesPorDefecto() {
  const diasEspeciales = {};
  for (const dia of DIAS) diasEspeciales[dia] = { comida: true, cena: true };
  return {
    reglasCategoria: [
      { categoria: "legumbre", minPorSemana: 2, maxPorSemana: "" },
      { categoria: "pescado", minPorSemana: 2, maxPorSemana: "" },
      { categoria: "carne", minPorSemana: 0, maxPorSemana: 2 },
    ],
    semanasSinRepetir: 3,
    diasEspeciales,
    estructura: structuredClone(ESTRUCTURA_POR_DEFECTO),
    criterios: { ...CRITERIOS_POR_DEFECTO },
  };
}

// ---------- bloques del día: cole, comida y cena con el mismo formato ----------

function icono(nombre) {
  return `<svg class="ic"><use href="#i-${nombre}"/></svg>`;
}

const BLOQUE = {
  cole: { icono: icono("cole"), titulo: "Cole" },
  comida: { icono: icono("hoy"), titulo: "Comida" },
  cena: { icono: icono("luna"), titulo: "Cena" },
};

function escapeHTML(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function lineaPlatoHTML(curso, contenido, extra = "") {
  return `<div class="plato-linea"><span class="plato-curso">${CURSO_LABEL[curso]}</span><div class="plato-linea-cuerpo">${contenido}</div>${extra}</div>`;
}

function nombreConIcono(categoria, nombre) {
  const icono = CATEGORIA_ICONO[categoria];
  return `<span class="plato-linea-nombre">${icono ? `<span class="plato-icono">${icono}</span>` : ""}${escapeHTML(nombre)}</span>`;
}

function tituloBloque(tipo) {
  return `<p class="bloque-titulo">${BLOQUE[tipo].icono} ${BLOQUE[tipo].titulo}</p>`;
}

// Menú del cole de un día (solo lectura; se edita en "Menú escolar").
function bloqueColeHTML(datosDia) {
  const lineas = CURSOS.map((curso) => {
    const p = datosDia?.[curso];
    if (!p?.nombre && !p?.categoria) return "";
    const guarnicion = curso === "segundo" && p.guarnicion ? `<span class="plato-guarnicion">+ ${escapeHTML(p.guarnicion)}</span>` : "";
    return lineaPlatoHTML(curso, nombreConIcono(p.categoria, p.nombre || "—") + guarnicion);
  }).join("");
  return `<div class="menu-bloque bloque-cole">${tituloBloque("cole")}${lineas || '<p class="hint">Sin menú del cole</p>'}</div>`;
}

function opcionesPlatoParaCurso(curso) {
  const orden = (a, b) => a.nombre.localeCompare(b.nombre, "es");
  const opcion = (p) => `<option value="${p.id}">${CATEGORIA_ICONO[p.categoria] || ""} ${escapeHTML(p.nombre)}</option>`;
  const todos = platosParaMenu();
  const delCurso = todos.filter((p) => cursoDePlato(p) === curso).sort(orden);
  const otros = todos.filter((p) => cursoDePlato(p) !== curso).sort(orden);
  return `<option value="">+ Elegir…</option>${delCurso.map(opcion).join("")}${otros.length ? `<optgroup label="Otros platos">${otros.map(opcion).join("")}</optgroup>` : ""}`;
}

// Comida o cena de casa de un día. Se muestran los cursos que la estructura
// de esa comida incluye (Reglas) y, además, cualquiera que ya tenga plato.
function bloqueCasaHTML(dia, comida, datosComida, editable) {
  const flags = restriccionesCache?.diasEspeciales?.[dia] || { comida: true, cena: true };
  if (!flags[comida]) {
    return `<div class="menu-bloque bloque-${comida} bloque-fuera">${tituloBloque(comida)}<p class="hint">No se come en casa</p></div>`;
  }
  const estructura = restriccionesCache?.estructura?.[comida] || ESTRUCTURA_POR_DEFECTO[comida];
  const datosAttr = (curso) => `data-dia="${dia}" data-comida="${comida}" data-curso="${curso}"`;

  const lineas = CURSOS.filter((c) => estructura[c] || datosComida?.[c]).map((curso) => {
    const id = datosComida?.[curso];
    if (id) {
      const plato = platoDeId(id);
      const botones = editable
        ? `<span class="plato-botones"><button type="button" class="btn-regenerar-plato" ${datosAttr(curso)} title="Otra receta (cumpliendo las reglas)" aria-label="Otra receta">${icono("recargar")}</button>` +
          `<button type="button" class="btn-quitar-plato" ${datosAttr(curso)} title="Quitar">×</button></span>`
        : "";
      return lineaPlatoHTML(curso, nombreConIcono(plato?.categoria, plato ? plato.nombre : "(plato borrado)") + (plato?.revisar ? AVISO_REVISAR_CORTO : ""), botones);
    }
    if (!editable) return lineaPlatoHTML(curso, '<span class="hint">—</span>');
    return lineaPlatoHTML(curso, `<select class="select-add-plato" ${datosAttr(curso)}>${opcionesPlatoParaCurso(curso)}</select>`);
  }).join("");

  return `<div class="menu-bloque bloque-${comida}">${tituloBloque(comida)}${lineas || '<p class="hint">Sin platos</p>'}</div>`;
}

// ---------- pestaña "Hoy" ----------

async function renderHoy() {
  const el = document.getElementById("hoy-content");
  el.classList.remove("loading");
  el.innerHTML = `<p class="loading">Cargando…</p>`;
  const hoy = new Date();
  const lunes = toISO(mondayOf(hoy));
  const diaKey = diaKeyFromDate(hoy);
  const menu = await obtenerMenuNormalizado(lunes);

  const fechaLegible = hoy.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
  const hora = hoy.getHours();
  const saludo = hora < 14 ? "Buenos días" : hora < 21 ? "Buenas tardes" : "Buenas noches";
  const cabecera = `
    <div class="hoy-hero">
      <p class="hoy-saludo">${saludo}</p>
      <h2>${fechaLegible}</h2>
    </div>
  `;

  const escolarHoy = DIAS_ESCOLAR.includes(diaKey) ? normalizarEscolarDia(menu?.menuEscolar?.[diaKey]) : null;
  const hayCole = escolarHoy && CURSOS.some((c) => escolarHoy[c]?.nombre);
  const diaMenu = menu?.dias?.[diaKey];
  const bloques = `
    <div class="hoy-bloques">
      ${hayCole ? bloqueColeHTML(escolarHoy) : ""}
      ${bloqueCasaHTML(diaKey, "comida", diaMenu?.comida, false)}
      ${bloqueCasaHTML(diaKey, "cena", diaMenu?.cena, false)}
    </div>
  `;

  const flagsHoy = restriccionesCache?.diasEspeciales?.[diaKey] || { comida: true, cena: true };
  const recetas = COMIDAS.filter((c) => flagsHoy[c]).flatMap((comida) =>
    CURSOS.filter((curso) => diaMenu?.[comida]?.[curso]).map((curso) =>
      renderRecetaBloque(comida, platoDeId(diaMenu[comida][curso]), curso)
    )
  );

  const sinNada = recetas.length === 0;
  el.innerHTML = `<div class="hoy-izq">${cabecera}${bloques}</div><div class="hoy-recetas">${sinNada
    ? `<div class="empty-state"><span class="empty-icono">${icono("calendario")}</span><p>No hay menú de casa generado para hoy. Ve a "Menú" para generarlo.</p></div>`
    : `<h3 class="hoy-recetas-titulo">Recetas de hoy</h3>${recetas.join("")}`}</div>`;
  // En la tablet apaisada la receta se lee al lado: la primera ya abierta.
  if (TABLET_APAISADA.matches) el.querySelector(".receta-card")?.setAttribute("open", "");
  cargarFotos(el);
  el.querySelectorAll("[data-leer]").forEach((b) => b.addEventListener("click", () => abrirLector(platoDeId(b.dataset.leer))));
  el.querySelectorAll("[data-compartir]").forEach((b) => b.addEventListener("click", () => compartirReceta(platoDeId(b.dataset.compartir))));
}

// Aviso de las recetas marcadas como "Necesita revisión".
const AVISO_REVISAR = `<p class="aviso-revisar"><strong>Receta pendiente de revisión.</strong> Comprueba los ingredientes y los pasos antes de cocinar.</p>`;
const AVISO_REVISAR_CORTO = `<span class="marca-revisar" title="Receta pendiente de revisión">revisar</span>`;

// Cada receta del día es una tarjeta plegable: a la vista solo el plato, y al
// tocarla se despliegan ingredientes y pasos.
function renderRecetaBloque(comida, plato, curso) {
  const etiqueta = `${BLOQUE[comida].titulo}${curso ? ` · ${CURSO_NOMBRE[curso]}` : ""}`;
  if (!plato) return `<div class="receta-card"><p class="comida-label" style="padding:1rem">${etiqueta}: plato no encontrado.</p></div>`;
  const ingredientes = (plato.ingredientes || []).map((i) => `<li>${escapeHTML(formatearIngrediente(i))}</li>`).join("");
  const pasos = (plato.pasos || []).map((p) => `<li>${escapeHTML(p)}</li>`).join("");
  return `
    <details class="receta-card" name="receta-hoy">
      <summary>
        <div class="receta-resumen">
          <p class="comida-label">${etiqueta}</p>
          <h3>${CATEGORIA_ICONO[plato.categoria] || ""} ${escapeHTML(plato.nombre)}${plato.revisar ? AVISO_REVISAR_CORTO : ""}</h3>
        </div>
      </summary>
      <div class="receta-cuerpo">
        ${fotoHTML(plato, "receta-foto")}
        ${plato.revisar ? AVISO_REVISAR : ""}
        ${ingredientes ? `<h4>Ingredientes</h4><ul class="ingredientes-chips">${ingredientes}</ul>` : ""}
        ${pasos ? `<h4>Preparación</h4><ol class="receta-pasos">${pasos}</ol>` : ""}
        ${plato.notaVariante ? `<p class="nota-variante"><strong>${escapeHTML(plato.varianteNombre)}:</strong> ${escapeHTML(plato.notaVariante)}</p>` : ""}
        ${!ingredientes && !pasos ? `<p class="hint">Este plato aún no tiene receta.</p>` : ""}
        ${plato.fuente ? `<p><a href="${escapeHTML(plato.fuente)}" target="_blank" rel="noopener">Ver receta original ↗</a></p>` : ""}
        <div class="receta-acciones">
          ${pasos || ingredientes ? `<button type="button" class="btn-ghost btn-small" data-leer="${escapeHTML(plato.id)}">${icono("altavoz")} Leer en voz alta</button>` : ""}
          <button type="button" class="btn-ghost btn-small" data-compartir="${escapeHTML(plato.id)}">${icono("compartir")} Compartir</button>
        </div>
      </div>
    </details>
  `;
}

// ---------- pestaña "Catálogo de platos": pasos (texto libre) ----------

function crearFilaDinamica(contenedorId, valor = "") {
  const contenedor = document.getElementById(contenedorId);
  const row = document.createElement("div");
  row.className = "dynamic-row";
  row.innerHTML = `<input type="text" value="${valor.replace(/"/g, "&quot;")}" /><button type="button" class="btn-remove-row" title="Quitar">×</button>`;
  row.querySelector(".btn-remove-row").addEventListener("click", () => row.remove());
  contenedor.appendChild(row);
}

function leerPasos() {
  return Array.from(document.querySelectorAll("#pasos-list input"))
    .map((i) => i.value.trim())
    .filter(Boolean);
}

function resetPasos(pasos = []) {
  document.getElementById("pasos-list").innerHTML = "";
  (pasos.length ? pasos : [""]).forEach((v) => crearFilaDinamica("pasos-list", v));
}

// ---------- pestaña "Catálogo de platos": ingredientes (nombre + cantidad + unidad) ----------

function crearFilaIngrediente(ing = {}) {
  const contenedor = document.getElementById("ingredientes-list");
  const row = document.createElement("div");
  row.className = "ingrediente-row";
  const nombre = (ing.nombre || "").replace(/"/g, "&quot;");
  row.innerHTML = `
    <input type="text" class="ing-nombre" placeholder="Ingrediente" list="alimentos-conocidos" value="${nombre}" />
    <input type="number" class="ing-cantidad" placeholder="Cant." min="0" step="0.1" value="${ing.cantidad ?? ""}" />
    <input type="text" class="ing-unidad" placeholder="Unidad" value="${ing.unidad || ""}" />
    <button type="button" class="btn-remove-row" title="Quitar">×</button>
  `;
  row.querySelector(".btn-remove-row").addEventListener("click", () => row.remove());
  contenedor.appendChild(row);
}

function resetIngredientes(ingredientes = []) {
  document.getElementById("ingredientes-list").innerHTML = "";
  const filas = ingredientes.length ? ingredientes.map(normalizarIngrediente) : [{}];
  filas.forEach(crearFilaIngrediente);
}

// Lee las filas de ingredientes y resuelve cada nombre contra el catálogo
// de alimentos (crea uno nuevo si no existe, o pide confirmación si hay uno
// muy parecido). Es async porque puede escribir en Firestore.
async function leerIngredientes() {
  const filas = Array.from(document.querySelectorAll("#ingredientes-list .ingrediente-row"));
  const resultado = [];
  for (const fila of filas) {
    const nombreTexto = fila.querySelector(".ing-nombre").value.trim();
    if (!nombreTexto) continue;
    const cantidadTexto = fila.querySelector(".ing-cantidad").value;
    const unidad = fila.querySelector(".ing-unidad").value.trim();
    const alimento = await resolverAlimento(nombreTexto);
    resultado.push({
      alimentoId: alimento.id,
      nombre: alimento.nombre,
      cantidad: cantidadTexto ? Number(cantidadTexto) : null,
      unidad,
    });
  }
  return resultado;
}

// ---------- pestaña "Catálogo de platos" ----------

function initFormPlato() {
  const form = document.getElementById("form-plato");
  const btnCancelar = document.getElementById("btn-cancelar-edicion");

  document.getElementById("btn-add-ingrediente").addEventListener("click", () => crearFilaIngrediente());
  document.getElementById("btn-add-paso").addEventListener("click", () => crearFilaDinamica("pasos-list"));
  document.getElementById("btn-add-variante").addEventListener("click", () => crearFilaVariante());
  initFotoReceta();
  initAgrupar();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("plato-id").value || null;
    const nombrePlato = document.getElementById("plato-nombre").value.trim();
    const ingredientes = await leerIngredientes();
    const plato = {
      id,
      nombre: nombrePlato,
      categoria: document.getElementById("plato-categoria").value,
      curso: document.getElementById("plato-curso").value,
      tiempoPrep: document.getElementById("plato-tiempo").value,
      fuente: document.getElementById("plato-fuente").value,
      favorito: document.getElementById("plato-favorito").checked,
      revisar: document.getElementById("plato-revisar").checked,
      ingredientes,
      pasos: leerPasos(),
      variantes: await leerVariantes(),
      fotoUrl: fotoNueva ? "" : document.getElementById("plato-foto-url").value,
      fotoPropia: fotoNueva === "quitar" ? false : Boolean(fotoNueva) || document.getElementById("plato-foto-propia").value === "1",
    };
    const idGuardado = await guardarPlato(plato);
    if (fotoNueva === "quitar") {
      borrarFoto(idGuardado);
      fotosCache.delete(idGuardado);
    } else if (fotoNueva) {
      guardarFoto(idGuardado, fotoNueva);
      fotosCache.set(idGuardado, Promise.resolve(fotoNueva));
    }
    cerrarPanel("panel-plato");
    platosCache = await listarPlatos();
    renderPlatosList();
    buildAlimentosConocidos();
    showToast(`"${plato.nombre}" guardado.`, "success");
  });

  btnCancelar.addEventListener("click", () => cerrarPanel("panel-plato"));

  // Al elegir categoría se propone el curso habitual; se puede cambiar a mano.
  const curso = document.getElementById("plato-curso");
  curso.addEventListener("change", () => (curso.dataset.manual = "1"));
  document.getElementById("plato-categoria").addEventListener("change", (e) => {
    if (curso.dataset.manual !== "1" && CURSO_POR_CATEGORIA[e.target.value]) curso.value = CURSO_POR_CATEGORIA[e.target.value];
  });

  document.getElementById("filtro-platos").addEventListener("input", renderPlatosList);

  resetIngredientes();
  resetPasos();
}

// ---------- formulario de receta: variaciones ----------

const SEPARA_INGREDIENTES = /\s*[;\n]\s*|,\s+(?=\D)/;

function ingredienteATexto(ing) {
  const { nombre, cantidad, unidad } = normalizarIngrediente(ing);
  return [cantidad, unidad, nombre].filter((x) => x != null && x !== "").join(" ");
}

function crearFilaVariante(v = {}) {
  const contenedor = document.getElementById("variantes-list");
  const fila = document.createElement("div");
  fila.className = "variante-row";
  fila.dataset.id = v.id || nuevoIdVariante();
  const categorias = document.getElementById("plato-categoria").innerHTML.replace(/<option value="">[^<]*<\/option>/, '<option value="">Misma categoría</option>');
  fila.innerHTML = `
    <div class="variante-fila">
      <input type="text" class="var-nombre" placeholder="Variación (ej. con pollo)" />
      <select class="var-categoria" title="Categoría de esta variación">${categorias}</select>
      <button type="button" class="btn-remove-row" title="Quitar variación">×</button>
    </div>
    <input type="text" class="var-ingredientes" placeholder="Ingredientes que añade (ej. 300 g de pollo, 1 pimiento)" />
    <input type="text" class="var-nota" placeholder="Nota para cocinarla (opcional)" />
  `;
  fila.querySelector(".var-nombre").value = v.nombre || "";
  fila.querySelector(".var-categoria").value = v.categoria || "";
  fila.querySelector(".var-ingredientes").value = (v.ingredientes || []).map(ingredienteATexto).join(", ");
  fila.querySelector(".var-nota").value = v.nota || "";
  fila.querySelector(".btn-remove-row").addEventListener("click", () => fila.remove());
  contenedor.appendChild(fila);
}

function resetVariantes(variantes = []) {
  document.getElementById("variantes-list").innerHTML = "";
  variantes.forEach(crearFilaVariante);
}

async function leerVariantes() {
  const variantes = [];
  for (const fila of document.querySelectorAll("#variantes-list .variante-row")) {
    const nombre = fila.querySelector(".var-nombre").value.trim();
    if (!nombre) continue;
    const ingredientes = [];
    for (const trozo of fila.querySelector(".var-ingredientes").value.split(SEPARA_INGREDIENTES).map((s) => s.trim()).filter(Boolean)) {
      const ing = parsearIngredienteTexto(trozo);
      if (!ing?.nombre) continue;
      const alimento = await resolverAlimento(ing.nombre);
      ingredientes.push({ alimentoId: alimento.id, nombre: alimento.nombre, cantidad: ing.cantidad ?? null, unidad: ing.unidad || "" });
    }
    variantes.push({
      id: fila.dataset.id,
      nombre,
      categoria: fila.querySelector(".var-categoria").value,
      ingredientes,
      nota: fila.querySelector(".var-nota").value.trim(),
    });
  }
  return variantes;
}

// ---------- formulario de receta: foto ----------

let fotoNueva = null; // null = sin cambios, "quitar" o la nueva imagen (data URL)

function mostrarFotoFormulario(plato) {
  fotoNueva = null;
  const preview = document.getElementById("plato-foto-preview");
  document.getElementById("plato-foto-url").value = plato?.fotoUrl || "";
  document.getElementById("plato-foto-propia").value = plato?.fotoPropia ? "1" : "";
  preview.hidden = true;
  preview.removeAttribute("src");
  document.getElementById("btn-plato-foto-quitar").hidden = !(plato?.fotoPropia || plato?.fotoUrl);
  if (plato?.fotoPropia) {
    fotoDeReceta(plato.id).then((datos) => {
      if (datos && document.getElementById("plato-id").value === plato.id) {
        preview.src = datos;
        preview.hidden = false;
      }
    });
  } else if (plato?.fotoUrl) {
    preview.src = plato.fotoUrl;
    preview.hidden = false;
  }
}

function initFotoReceta() {
  const input = document.getElementById("plato-foto-input");
  const preview = document.getElementById("plato-foto-preview");
  document.getElementById("btn-plato-foto").addEventListener("click", () => {
    input.value = "";
    input.click();
  });
  input.addEventListener("change", async () => {
    if (!input.files?.[0]) return;
    try {
      fotoNueva = "data:image/jpeg;base64," + (await fotoEnBase64(input.files[0], 1000));
      preview.src = fotoNueva;
      preview.hidden = false;
      document.getElementById("btn-plato-foto-quitar").hidden = false;
    } catch (e) {
      showToast(`No se ha podido usar esa foto: ${e.message}`, "error");
    }
  });
  document.getElementById("btn-plato-foto-quitar").addEventListener("click", () => {
    fotoNueva = "quitar";
    preview.hidden = true;
    preview.removeAttribute("src");
    document.getElementById("plato-foto-url").value = "";
    document.getElementById("btn-plato-foto-quitar").hidden = true;
  });
}

// ---------- agrupar recetas parecidas como variaciones ----------

const sinAcentosMin = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

// Recetas sin variaciones cuyo nombre es "X con Y" y comparten la X (y el tipo de plato).
function gruposParecidos() {
  const grupos = new Map();
  for (const p of platosCache) {
    if (p.variantes?.length) continue;
    const m = (p.nombre || "").match(/^(.+?)\s+(con\s+.+)$/i);
    if (!m) continue;
    const clave = `${sinAcentosMin(m[1])}|${cursoDePlato(p)}`;
    if (!grupos.has(clave)) grupos.set(clave, { base: m[1].trim(), platos: [] });
    grupos.get(clave).platos.push({ plato: p, resto: m[2].trim() });
  }
  return [...grupos.values()].filter((g) => g.platos.length >= 2);
}

function initAgrupar() {
  const modal = document.getElementById("agrupar-modal");
  let grupos = [];
  document.getElementById("btn-agrupar-recetas").addEventListener("click", () => {
    grupos = gruposParecidos();
    if (!grupos.length) {
      showToast("No hay recetas parecidas para agrupar (se buscan nombres como «Arroz con pollo» y «Arroz con atún»).", "info");
      return;
    }
    document.getElementById("agrupar-lista").innerHTML = grupos
      .map(
        (g, i) => `
        <label class="agrupar-grupo">
          <input type="checkbox" data-grupo="${i}" checked />
          <span><strong>${escapeHTML(g.base)}</strong>
            <span class="hint">${g.platos.map((x) => escapeHTML(x.resto)).join(" · ")}</span></span>
        </label>`
      )
      .join("");
    modal.hidden = false;
  });
  document.getElementById("agrupar-cancelar").addEventListener("click", () => (modal.hidden = true));
  document.getElementById("agrupar-aplicar").addEventListener("click", async () => {
    const elegidos = [...modal.querySelectorAll("[data-grupo]:checked")].map((c) => grupos[Number(c.dataset.grupo)]);
    modal.hidden = true;
    for (const g of elegidos) await agruparComoVariaciones(g);
    if (!elegidos.length) return;
    platosCache = await listarPlatos();
    renderPlatosList();
    showToast(`Agrupadas ${elegidos.length} ${elegidos.length === 1 ? "receta" : "recetas"}. Revisa los ingredientes comunes y los pasos.`, "success");
  });
}

async function agruparComoVariaciones(grupo) {
  const clave = (ing) => sinAcentosMin(normalizarIngrediente(ing).nombre);
  const [primera, ...resto] = grupo.platos.map((x) => x.plato);
  const comunes = new Set((primera.ingredientes || []).map(clave).filter((k) => grupo.platos.every((x) => (x.plato.ingredientes || []).some((i) => clave(i) === k))));
  const alias = {};
  const variantes = grupo.platos.map(({ plato, resto: nombre }) => {
    const id = nuevoIdVariante();
    alias[plato.id] = id;
    return {
      id,
      nombre,
      categoria: plato.categoria,
      ingredientes: (plato.ingredientes || []).filter((i) => !comunes.has(clave(i))),
      nota: "",
    };
  });
  await guardarPlato({
    id: primera.id,
    nombre: grupo.base,
    ingredientes: (primera.ingredientes || []).filter((i) => comunes.has(clave(i))),
    variantes,
    alias: { ...(primera.alias || {}), ...alias },
    revisar: true,
  });
  for (const p of resto) {
    await borrarPlato(p.id);
    if (p.fotoPropia) borrarFoto(p.id);
  }
}

function resetFormPlato() {
  document.getElementById("form-plato").reset();
  document.getElementById("plato-id").value = "";
  document.getElementById("plato-fuente").value = "";
  document.getElementById("plato-favorito").checked = false;
  document.getElementById("plato-revisar").checked = false;
  resetVariantes();
  mostrarFotoFormulario(null);
  document.getElementById("plato-curso").dataset.manual = "";
  document.getElementById("btn-cancelar-edicion").hidden = true;
  resetIngredientes();
  resetPasos();
}

function buildFiltroCategoriaChips() {
  const cont = document.getElementById("filtro-categoria-chips");
  cont.innerHTML = Object.keys(CATEGORIA_LABEL)
    .map((cat) => `<button type="button" class="chip-filtro" data-cat="${cat}">${categoriaTexto(cat)}</button>`)
    .join("");
  cont.querySelectorAll(".chip-filtro").forEach((btn) => {
    btn.addEventListener("click", () => {
      filtroCategoriaActiva = filtroCategoriaActiva === btn.dataset.cat ? "" : btn.dataset.cat;
      cont.querySelectorAll(".chip-filtro").forEach((b) => b.classList.toggle("active", b.dataset.cat === filtroCategoriaActiva));
      renderPlatosList();
    });
  });
}

function renderPlatosList() {
  const contenedor = document.getElementById("lista-platos");
  const texto = document.getElementById("filtro-platos").value.trim().toLowerCase();
  contenedor.innerHTML = "";

  const filtrados = platosCache.filter((p) => {
    const coincideTexto = !texto || p.nombre.toLowerCase().includes(texto);
    const coincideCategoria =
      !filtroCategoriaActiva || p.categoria === filtroCategoriaActiva || (p.variantes || []).some((v) => v.categoria === filtroCategoriaActiva);
    return coincideTexto && coincideCategoria;
  });

  if (filtrados.length === 0) {
    contenedor.innerHTML = `<div class="empty-state"><span class="empty-icono">${icono("buscar")}</span><p>${platosCache.length === 0 ? "Aún no hay recetas. Pulsa + para añadir la primera." : "No hay recetas que coincidan."}</p></div>`;
    return;
  }

  for (const cat of Object.keys(CATEGORIA_LABEL)) {
    const items = filtrados
      .filter((p) => p.categoria === cat)
      .sort((a, b) => (b.favorito ? 1 : 0) - (a.favorito ? 1 : 0) || a.nombre.localeCompare(b.nombre, "es"));
    if (items.length === 0) continue;

    const seccion = document.createElement("section");
    seccion.className = "platos-seccion";
    seccion.innerHTML = `<h3 class="platos-seccion-titulo">${categoriaTexto(cat)} <span class="hint">(${items.length})</span></h3><ul class="platos-lista"></ul>`;
    const ul = seccion.querySelector("ul");

    for (const plato of items) {
      const li = document.createElement("li");
      const sinReceta = !(plato.ingredientes || []).length && !(plato.pasos || []).length;
      const nVariantes = (plato.variantes || []).length;
      li.innerHTML = `
        <button type="button" class="plato-abrir" title="Ver receta">
          <strong>${escapeHTML(plato.nombre)}</strong>
          <span class="plato-meta hint">${CURSO_NOMBRE[cursoDePlato(plato)]} · ${TIEMPO_LABEL[plato.tiempoPrep] || TIEMPO_LABEL.normal}${nVariantes ? ` · ${nVariantes} ${nVariantes === 1 ? "variación" : "variaciones"}` : ""}${sinReceta ? " · sin receta" : ""}${plato.revisar ? AVISO_REVISAR_CORTO : ""}</span>
        </button>
        <div class="plato-actions">
          <button data-action="favorito" class="${plato.favorito ? "fav-activo" : ""}" title="${plato.favorito ? "Quitar de favoritos" : "Marcar como favorito"}">${icono("estrella")}</button>
          <button data-action="editar" title="Editar">${icono("lapiz")}</button>
          <button data-action="borrar" title="Borrar">${icono("papelera")}</button>
        </div>
      `;
      li.querySelector('[data-action="favorito"]').addEventListener("click", async () => {
        await guardarPlato({ ...plato, favorito: !plato.favorito });
        platosCache = await listarPlatos();
        renderPlatosList();
      });
      li.querySelector(".plato-abrir").addEventListener("click", () => abrirReceta(plato));
      li.querySelector('[data-action="editar"]').addEventListener("click", () => cargarPlatoEnForm(plato));
      li.querySelector('[data-action="borrar"]').addEventListener("click", async () => {
        const ok = await confirmDialog(`¿Borrar "${plato.nombre}"?`);
        if (!ok) return;
        await borrarPlato(plato.id);
        if (plato.fotoPropia) borrarFoto(plato.id);
        platosCache = await listarPlatos();
        renderPlatosList();
        showToast(`"${plato.nombre}" borrado.`, "success");
      });
      ul.appendChild(li);
    }
    contenedor.appendChild(seccion);
  }
}

// ---------- receta de un plato (al pulsarlo en la lista) ----------

const TIEMPO_LABEL = { rapido: "Rápido", normal: "Tiempo normal", largo: "Largo" };
let platoEnReceta = null;

function abrirReceta(plato) {
  platoEnReceta = plato;
  const ingredientes = (plato.ingredientes || []).map((i) => `<li>${escapeHTML(formatearIngrediente(i))}</li>`).join("");
  const pasos = (plato.pasos || []).map((p) => `<li>${escapeHTML(p)}</li>`).join("");
  const meta = [categoriaTexto(plato.categoria), CURSO_NOMBRE[cursoDePlato(plato)], TIEMPO_LABEL[plato.tiempoPrep] || TIEMPO_LABEL.normal];
  const variaciones = (plato.variantes || [])
    .map((v) => {
      const extra = (v.ingredientes || []).map(formatearIngrediente).join(", ");
      return `<li>
        <strong>${CATEGORIA_ICONO[v.categoria || plato.categoria] || ""} ${escapeHTML(nombreConVariante(plato, v))}</strong>
        ${extra ? `<div class="hint">Añade: ${escapeHTML(extra)}</div>` : ""}
        ${v.nota ? `<div class="hint">${escapeHTML(v.nota)}</div>` : ""}
      </li>`;
    })
    .join("");
  document.getElementById("receta-modal-contenido").innerHTML = `
    ${fotoHTML(plato, "receta-modal-foto")}
    <p class="hint receta-modal-meta">${meta.filter(Boolean).join(" · ")}${plato.favorito ? ` · <span class="fav-activo">${icono("estrella")}</span> Favorito` : ""}</p>
    <h3 id="receta-modal-titulo" class="receta-modal-titulo">${escapeHTML(plato.nombre)}</h3>
    ${plato.revisar ? AVISO_REVISAR : ""}
    ${ingredientes ? `<h4>Ingredientes</h4><ul class="ingredientes-chips">${ingredientes}</ul>` : ""}
    ${pasos ? `<h4>Preparación</h4><ol class="receta-pasos">${pasos}</ol>` : ""}
    ${variaciones ? `<h4>Variaciones</h4><ul class="variaciones-lista">${variaciones}</ul>` : ""}
    ${!ingredientes && !pasos ? `<p class="hint">Este plato aún no tiene receta. Pulsa «Editar» para añadir los ingredientes y los pasos.</p>` : ""}
    ${plato.fuente ? `<p><a href="${escapeHTML(plato.fuente)}" target="_blank" rel="noopener">Ver receta original ↗</a></p>` : ""}`;
  document.getElementById("receta-modal").hidden = false;
  document.getElementById("receta-modal-leer").hidden = !ingredientes && !pasos;
  document.getElementById("receta-modal-cerrar").focus();
  cargarFotos(document.getElementById("receta-modal-contenido"));
}

function cerrarReceta() {
  document.getElementById("receta-modal").hidden = true;
  platoEnReceta = null;
}

function initReceta() {
  const modal = document.getElementById("receta-modal");
  document.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => !modal.hidden && cerrarReceta()));
  document.getElementById("receta-modal-cerrar").addEventListener("click", cerrarReceta);
  document.getElementById("receta-modal-leer").addEventListener("click", () => platoEnReceta && abrirLector(platoEnReceta));
  document.getElementById("receta-modal-compartir").addEventListener("click", () => platoEnReceta && compartirReceta(platoEnReceta));
  document.getElementById("receta-modal-editar").addEventListener("click", () => {
    const plato = platoEnReceta;
    cerrarReceta();
    if (plato) cargarPlatoEnForm(plato);
  });
  // Tocar fuera de la tarjeta o pulsar Escape también cierra.
  modal.addEventListener("click", (e) => {
    if (e.target === modal) cerrarReceta();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) cerrarReceta();
  });
}

// ---------- compartir una receta (WhatsApp, correo…) ----------

function textoReceta(plato) {
  const lineas = [`*${plato.nombre}*`];
  const ingredientes = (plato.ingredientes || []).map((i) => `- ${formatearIngrediente(i)}`);
  if (ingredientes.length) lineas.push("", "Ingredientes:", ...ingredientes);
  const pasos = (plato.pasos || []).map((p, i) => `${i + 1}. ${p}`);
  if (pasos.length) lineas.push("", "Preparación:", ...pasos);
  if (plato.notaVariante) lineas.push("", `${plato.varianteNombre}: ${plato.notaVariante}`);
  const variaciones = (plato.variantes || []).map((v) => {
    const extra = (v.ingredientes || []).map(formatearIngrediente).join(", ");
    return `- ${nombreConVariante(plato, v)}${extra ? ` (añade: ${extra})` : ""}${v.nota ? `. ${v.nota}` : ""}`;
  });
  if (variaciones.length) lineas.push("", "Variaciones:", ...variaciones);
  if (plato.fuente) lineas.push("", `Receta original: ${plato.fuente}`);
  return lineas.join("\n");
}

// En el móvil y la tablet abre el menú de compartir del sistema (WhatsApp,
// Gmail…), con la foto si es propia; si no lo hay, WhatsApp o correo.
async function compartirReceta(plato) {
  if (!plato) return;
  const texto = textoReceta(plato);
  if (navigator.share) {
    const datos = { title: plato.nombre, text: texto };
    if (plato.fotoPropia) {
      const foto = await fotoDeReceta(plato.base || plato.id);
      if (foto) {
        const archivo = new File([await (await fetch(foto)).blob()], `${plato.nombre}.jpg`, { type: "image/jpeg" });
        if (navigator.canShare?.({ files: [archivo] })) datos.files = [archivo];
      }
    }
    try {
      await navigator.share(datos);
    } catch (e) {
      if (e.name !== "AbortError") showToast(`No se ha podido compartir: ${e.message}`, "error");
    }
    return;
  }
  document.getElementById("compartir-whatsapp").href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
  document.getElementById("compartir-correo").href = `mailto:?subject=${encodeURIComponent(plato.nombre)}&body=${encodeURIComponent(texto)}`;
  document.getElementById("compartir-modal").hidden = false;
}

function initCompartir() {
  const modal = document.getElementById("compartir-modal");
  const cerrar = () => (modal.hidden = true);
  document.getElementById("compartir-cerrar").addEventListener("click", cerrar);
  modal.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setTimeout(cerrar, 300)));
}

// ---------- leer la receta en voz alta, paso a paso ----------
//
// Con «Control por voz» activado, mientras el lector está abierto se escucha
// entre lectura y lectura (nunca mientras habla, para no oírse a sí mismo) y
// se obedecen órdenes cortas: siguiente, anterior, repite, ingredientes,
// paso N, para.

const lector = { pasos: [], i: 0, ingredientes: "", indicePaso: {} };

function pasosParaLeer(plato) {
  const pasos = [plato.nombre];
  const indicePaso = {};
  const ingredientes = (plato.ingredientes || []).map((i) => {
    const { cantidad, unidad } = normalizarIngrediente(i);
    const nombre = normalizarIngrediente(i).nombre.toLowerCase();
    if (cantidad != null && unidad) return `${cantidad} ${unidad} de ${nombre}`;
    return cantidad != null ? `${cantidad} ${nombre}` : nombre;
  });
  const textoIngredientes = ingredientes.length ? `Ingredientes: ${ingredientes.join(", ")}.` : "";
  if (textoIngredientes) pasos.push(textoIngredientes);
  (plato.pasos || []).forEach((p, i) => {
    indicePaso[i + 1] = pasos.length;
    pasos.push(`Paso ${i + 1}. ${p}`);
  });
  if (plato.notaVariante) pasos.push(`Para ${plato.varianteNombre}: ${plato.notaVariante}`);
  pasos.push("Fin de la receta. ¡Que aproveche!");
  return { pasos, textoIngredientes, indicePaso };
}

function vozEspanol() {
  const voces = speechSynthesis.getVoices();
  return voces.find((v) => v.lang === "es-ES" && /google/i.test(v.name)) || voces.find((v) => v.lang === "es-ES") || voces.find((v) => v.lang?.startsWith("es"));
}

// Lee un texto; al terminar, si el control por voz está activo, vuelve a escuchar.
function hablar(texto, alTerminar) {
  pararEscucha();
  speechSynthesis.cancel();
  const frase = new SpeechSynthesisUtterance(texto);
  frase.lang = "es-ES";
  const voz = vozEspanol();
  if (voz) frase.voice = voz;
  frase.rate = 0.95;
  frase.onend = () => {
    alTerminar?.();
    escucharEnUnMomento();
  };
  speechSynthesis.speak(frase);
}

function pintarPasoActual() {
  document.getElementById("lector-texto").textContent = lector.pasos[lector.i];
  document.getElementById("lector-paso").textContent = `${lector.i + 1} de ${lector.pasos.length}`;
  document.getElementById("lector-anterior").disabled = lector.i === 0;
  document.getElementById("lector-siguiente").disabled = lector.i === lector.pasos.length - 1;
}

function leerPasoActual() {
  pintarPasoActual();
  hablar(lector.pasos[lector.i]);
}

function irAPasoLector(i) {
  lector.i = Math.min(lector.pasos.length - 1, Math.max(0, i));
  leerPasoActual();
}

// Lee los ingredientes sin perder el paso en el que se estaba.
function leerIngredientesLector() {
  if (!lector.ingredientes) {
    hablar("Esta receta no tiene ingredientes apuntados.");
    return;
  }
  document.getElementById("lector-texto").textContent = lector.ingredientes;
  hablar(lector.ingredientes, pintarPasoActual);
}

function abrirLector(plato) {
  if (!plato) return;
  if (!("speechSynthesis" in window)) {
    showToast("Este navegador no puede leer en voz alta.", "error");
    return;
  }
  const { pasos, textoIngredientes, indicePaso } = pasosParaLeer(plato);
  Object.assign(lector, { pasos, i: 0, ingredientes: textoIngredientes, indicePaso });
  document.getElementById("lector-titulo").textContent = plato.nombre;
  document.getElementById("lector").hidden = false;
  pantallaEncendida("lector", true); // que no se apague mientras se cocina
  pintarVoz();
  leerPasoActual();
}

function cerrarLector() {
  pararEscucha();
  speechSynthesis.cancel();
  document.getElementById("lector").hidden = true;
  pantallaEncendida("lector", false);
}

function initLector() {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.getVoices(); // en Chrome las voces se cargan la primera vez que se piden
  document.getElementById("lector-cerrar").addEventListener("click", cerrarLector);
  document.getElementById("lector-repetir").addEventListener("click", leerPasoActual);
  document.getElementById("lector-anterior").addEventListener("click", () => irAPasoLector(lector.i - 1));
  document.getElementById("lector-siguiente").addEventListener("click", () => irAPasoLector(lector.i + 1));
  initControlPorVoz();
}

// ---------- control por voz del lector ----------

const Reconocimiento = window.SpeechRecognition || window.webkitSpeechRecognition;
const voz = {
  activo: (() => {
    try { return localStorage.getItem("fame-control-voz") === "1"; } catch (e) { return false; }
  })(),
  rec: null, // reconocimiento en marcha
  reintento: null,
};

const NUMEROS = { uno: 1, un: 1, primero: 1, dos: 2, segundo: 2, tres: 3, tercero: 3, cuatro: 4, cuarto: 4, cinco: 5, quinto: 5, seis: 6, sexto: 6, siete: 7, septimo: 7, ocho: 8, octavo: 8, nueve: 9, noveno: 9, diez: 10, decimo: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15 };

// Qué orden es una frase reconocida: { orden, paso? } o null.
function interpretarOrden(frase) {
  const t = (frase || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ ]/g, " ");
  const hay = (re) => re.test(t);
  if (hay(/\b(para|parar|terminar|termina|stop|salir|cierra|cerrar|basta)\b/)) return { orden: "parar" };
  if (hay(/\bingredientes?\b/)) return { orden: "ingredientes" };
  const paso = t.match(/\bpaso (?:numero )?(\d+|[a-z]+)\b/);
  if (paso) {
    const n = Number(paso[1]) || NUMEROS[paso[1]];
    if (n) return { orden: "paso", paso: n };
  }
  if (hay(/\b(anterior|atras|vuelve|volver|antes)\b/)) return { orden: "anterior" };
  if (hay(/\b(repite|repetir|repiteme|otra vez|de nuevo|como|que has dicho|no te he oido)\b/)) return { orden: "repetir" };
  if (hay(/\b(siguiente|sigue|seguir|vale|venga|adelante|continua|continuar|ok|okey|listo|hecho|ya)\b/)) return { orden: "siguiente" };
  return null;
}

function ejecutarOrden({ orden, paso }) {
  if (orden === "parar") return cerrarLector();
  if (orden === "ingredientes") return leerIngredientesLector();
  if (orden === "anterior") return irAPasoLector(lector.i - 1);
  if (orden === "repetir") return leerPasoActual();
  if (orden === "siguiente") return irAPasoLector(lector.i + 1);
  if (orden === "paso") {
    const i = lector.indicePaso[paso];
    if (i == null) return hablar(`Esta receta no tiene paso ${paso}.`);
    return irAPasoLector(i);
  }
}

function mostrarOido(texto) {
  document.getElementById("lector-oido").textContent = texto;
}

function pintarVoz() {
  const btn = document.getElementById("lector-voz");
  btn.classList.toggle("activo", voz.activo);
  btn.title = voz.activo ? "Control por voz activado (pulsa para desactivar)" : "Control por voz";
  document.getElementById("lector-oido").hidden = !voz.activo;
  if (voz.activo) mostrarOido("Di «siguiente», «anterior», «repite», «ingredientes», «paso 3» o «para».");
}

function pararEscucha() {
  clearTimeout(voz.reintento);
  if (voz.rec) {
    const rec = voz.rec;
    voz.rec = null;
    rec.onend = null;
    rec.abort();
  }
}

function escucharEnUnMomento(ms = 250) {
  clearTimeout(voz.reintento);
  voz.reintento = setTimeout(escuchar, ms);
}

// Escucha una frase; al acabar (con o sin orden) vuelve a escuchar mientras
// el lector siga abierto y no esté hablando.
function escuchar() {
  if (!voz.activo || voz.rec || document.getElementById("lector").hidden) return;
  if (speechSynthesis.speaking) return escucharEnUnMomento(400);
  const rec = new Reconocimiento();
  rec.lang = "es-ES";
  rec.interimResults = false;
  rec.maxAlternatives = 3;
  rec.continuous = false;
  rec.onresult = (e) => {
    const alternativas = [...e.results[0]].map((a) => a.transcript);
    const orden = alternativas.map(interpretarOrden).find(Boolean);
    mostrarOido(orden ? `Has dicho: «${alternativas[0]}»` : `No te he entendido: «${alternativas[0]}»`);
    if (orden) ejecutarOrden(orden);
  };
  rec.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      desactivarVoz("Sin permiso para usar el micrófono. Actívalo en los ajustes de Chrome para esta web.");
    } else if (e.error === "network") {
      desactivarVoz("El control por voz necesita conexión a internet.");
    }
    // "no-speech", "aborted", "no-match": se vuelve a escuchar al terminar.
  };
  rec.onend = () => {
    if (voz.rec === rec) voz.rec = null;
    escucharEnUnMomento();
  };
  voz.rec = rec;
  mostrarOido(document.getElementById("lector-oido").textContent.startsWith("Has dicho") ? document.getElementById("lector-oido").textContent : "Escuchando…");
  try {
    rec.start();
  } catch (e) {
    voz.rec = null;
    escucharEnUnMomento(800);
  }
}

function desactivarVoz(motivo) {
  voz.activo = false;
  try { localStorage.setItem("fame-control-voz", "0"); } catch (e) {}
  pararEscucha();
  pintarVoz();
  if (motivo) showToast(motivo, "error");
}

function initControlPorVoz() {
  const btn = document.getElementById("lector-voz");
  if (!Reconocimiento) return; // el botón se queda oculto
  btn.hidden = false;
  btn.addEventListener("click", () => {
    if (voz.activo) return desactivarVoz();
    voz.activo = true;
    try { localStorage.setItem("fame-control-voz", "1"); } catch (e) {}
    pintarVoz();
    escucharEnUnMomento(0);
  });
}

// ---------- mantener la pantalla encendida ----------
//
// Con el botón de la cabecera (hasta volver a pulsarlo o cerrar la app) y,
// solo mientras dura, al leer una receta en voz alta. El sistema suelta el
// bloqueo cuando la app pasa a segundo plano; se vuelve a pedir al volver.

const pantalla = { motivos: new Set(), bloqueo: null };

function pantallaEncendida(motivo, activar) {
  if (activar) pantalla.motivos.add(motivo);
  else pantalla.motivos.delete(motivo);
  actualizarPantallaEncendida();
}

async function actualizarPantallaEncendida() {
  const quiere = pantalla.motivos.size > 0 && document.visibilityState === "visible";
  if (quiere && !pantalla.bloqueo && "wakeLock" in navigator) {
    try {
      pantalla.bloqueo = await navigator.wakeLock.request("screen");
      pantalla.bloqueo.addEventListener("release", () => (pantalla.bloqueo = null));
    } catch (e) {
      if (pantalla.motivos.has("boton")) showToast(`No se ha podido mantener la pantalla encendida: ${e.message}`, "error");
      pantalla.motivos.delete("boton");
    }
  } else if (!quiere && pantalla.bloqueo) {
    await pantalla.bloqueo.release().catch(() => {});
    pantalla.bloqueo = null;
  }
  const btn = document.getElementById("btn-pantalla");
  const activo = pantalla.motivos.has("boton");
  btn.classList.toggle("activo", activo);
  btn.title = activo ? "Pantalla siempre encendida (pulsa para desactivar)" : "Mantener la pantalla encendida";
}

function initPantallaEncendida() {
  const btn = document.getElementById("btn-pantalla");
  if (!("wakeLock" in navigator)) return; // el botón se queda oculto
  btn.hidden = false;
  btn.addEventListener("click", () => {
    const activar = !pantalla.motivos.has("boton");
    pantallaEncendida("boton", activar);
    showToast(activar ? "La pantalla no se apagará sola mientras Fame esté abierta." : "La pantalla vuelve a apagarse sola.", "info");
  });
  document.addEventListener("visibilitychange", actualizarPantallaEncendida);
}

function cargarPlatoEnForm(plato) {
  document.getElementById("plato-id").value = plato.id;
  document.getElementById("plato-nombre").value = plato.nombre || "";
  document.getElementById("plato-categoria").value = plato.categoria || "";
  document.getElementById("plato-curso").value = cursoDePlato(plato);
  document.getElementById("plato-curso").dataset.manual = plato.curso ? "1" : "";
  document.getElementById("plato-tiempo").value = plato.tiempoPrep || "normal";
  document.getElementById("plato-fuente").value = plato.fuente || "";
  document.getElementById("plato-favorito").checked = !!plato.favorito;
  document.getElementById("plato-revisar").checked = !!plato.revisar;
  resetVariantes(plato.variantes || []);
  mostrarFotoFormulario(plato);
  resetIngredientes(plato.ingredientes || []);
  resetPasos(plato.pasos || []);
  document.getElementById("btn-cancelar-edicion").hidden = false;
  document.querySelector('[data-tab="platos"]').click();
  abrirPanel("panel-plato", true);
}

// ---------- pestaña "Restricciones": tabla de días ----------

function buildDiasEspecialesTabla() {
  const tbody = document.querySelector("#dias-especiales-tabla tbody");
  tbody.innerHTML = "";
  for (const dia of DIAS) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${DIA_LABEL[dia]}</td>
      <td><input type="checkbox" data-dia="${dia}" data-comida="comida" /></td>
      <td><input type="checkbox" data-dia="${dia}" data-comida="cena" /></td>
    `;
    tbody.appendChild(tr);
  }
}

// ---------- pestaña "Restricciones": reglas por categoría dinámicas ----------

function crearFilaRegla(regla = {}) {
  const contenedor = document.getElementById("reglas-list");
  const row = document.createElement("div");
  row.className = "regla-row";
  const opciones = Object.keys(CATEGORIA_LABEL)
    .map((val) => `<option value="${val}" ${regla.categoria === val ? "selected" : ""}>${categoriaTexto(val)}</option>`)
    .join("");
  row.innerHTML = `
    <select class="regla-categoria">${opciones}</select>
    <input type="number" class="regla-min" placeholder="Mín" title="Mínimo por semana" min="0" max="14" value="${regla.minPorSemana ?? ""}" />
    <input type="number" class="regla-max" placeholder="Máx" title="Máximo por semana" min="0" max="14" value="${regla.maxPorSemana ?? ""}" />
    <button type="button" class="btn-remove-row" title="Quitar regla">×</button>
  `;
  row.querySelector(".btn-remove-row").addEventListener("click", () => row.remove());
  contenedor.appendChild(row);
}

function leerReglas() {
  return Array.from(document.querySelectorAll("#reglas-list .regla-row"))
    .map((row) => ({
      categoria: row.querySelector(".regla-categoria").value,
      minPorSemana: row.querySelector(".regla-min").value ? Number(row.querySelector(".regla-min").value) : 0,
      maxPorSemana: row.querySelector(".regla-max").value ? Number(row.querySelector(".regla-max").value) : "",
    }))
    .filter((r) => r.categoria);
}

function resetReglas(reglas) {
  document.getElementById("reglas-list").innerHTML = "";
  (reglas && reglas.length ? reglas : [{}]).forEach(crearFilaRegla);
}

function renderConfigForm() {
  const cfg = restriccionesCache || restriccionesPorDefecto();
  document.getElementById("cfg-semanas-sin-repetir").value = cfg.semanasSinRepetir;
  const criterios = { ...CRITERIOS_POR_DEFECTO, ...cfg.criterios };
  document.getElementById("cfg-comida-como-cole").checked = criterios.comidaComoCole;
  document.getElementById("cfg-cena-complementaria").checked = criterios.cenaComplementaria;
  document.getElementById("cfg-cenas-rapidas").checked = criterios.cenasRapidas;
  resetReglas(cfg.reglasCategoria);
  document.querySelectorAll("#dias-especiales-tabla input[type=checkbox]").forEach((input) => {
    const { dia, comida } = input.dataset;
    input.checked = cfg.diasEspeciales?.[dia]?.[comida] !== false;
  });
  document.querySelectorAll("#estructura-tabla input[type=checkbox]").forEach((input) => {
    const { comida, curso } = input.dataset;
    input.checked = (cfg.estructura?.[comida] || ESTRUCTURA_POR_DEFECTO[comida])[curso] !== false;
  });
}

function leerEstructura() {
  const estructura = { comida: {}, cena: {} };
  document.querySelectorAll("#estructura-tabla input[type=checkbox]").forEach((input) => {
    estructura[input.dataset.comida][input.dataset.curso] = input.checked;
  });
  return estructura;
}

function initFormConfig() {
  document.getElementById("btn-add-regla").addEventListener("click", () => crearFilaRegla({}));

  document.getElementById("form-config").addEventListener("submit", async (e) => {
    e.preventDefault();
    const diasEspeciales = {};
    for (const dia of DIAS) {
      diasEspeciales[dia] = {
        comida: document.querySelector(`#dias-especiales-tabla [data-dia="${dia}"][data-comida="comida"]`).checked,
        cena: document.querySelector(`#dias-especiales-tabla [data-dia="${dia}"][data-comida="cena"]`).checked,
      };
    }
    restriccionesCache = {
      reglasCategoria: leerReglas(),
      semanasSinRepetir: Number(document.getElementById("cfg-semanas-sin-repetir").value),
      diasEspeciales,
      estructura: leerEstructura(),
      criterios: {
        comidaComoCole: document.getElementById("cfg-comida-como-cole").checked,
        cenaComplementaria: document.getElementById("cfg-cena-complementaria").checked,
        cenasRapidas: document.getElementById("cfg-cenas-rapidas").checked,
      },
    };
    await guardarRestricciones(restriccionesCache);
    showToast("Restricciones guardadas.", "success");
  });
}

// ---------- pestaña "Menú semanal": menú escolar ----------

// Cada día del cole tiene tres líneas: primer plato, segundo (con su
// guarnición) y postre, cada una con el nombre exacto y su categoría.
const TIPOS_ESCOLAR = [
  { tipo: "primero", etiqueta: "1º", placeholder: "Primer plato" },
  { tipo: "segundo", etiqueta: "2º", placeholder: "Segundo plato" },
  { tipo: "postre", etiqueta: "Postre", placeholder: "Postre" },
];

function opcionesCategoriaEscolar(tipo) {
  const lista = Object.keys(CATEGORIA_LABEL).filter((c) => CATEGORIAS_POSTRE.includes(c) === (tipo === "postre"));
  return `<option value="">—</option>` + lista.map((c) => `<option value="${c}">${categoriaTexto(c)}</option>`).join("");
}

function campoEscolar(dia, tipo, clase) {
  return document.querySelector(`#menu-escolar-grid .${clase}[data-dia="${dia}"][data-tipo="${tipo}"]`);
}

// El icono visible (a la izquierda del nombre) refleja siempre la categoría
// elegida en el <select> oculto tras él; tocar el icono abre ese desplegable.
function sincronizarIconoEscolar(select) {
  const emoji = select.closest(".icono-cat")?.querySelector(".icono-cat-emoji");
  if (emoji) emoji.textContent = CATEGORIA_ICONO[select.value] || "❔";
}

function buildMenuEscolarGrid() {
  const cont = document.getElementById("menu-escolar-grid");
  cont.innerHTML = "";
  for (const dia of DIAS_ESCOLAR) {
    const fila = document.createElement("div");
    fila.className = "escolar-fila";
    const lineas = TIPOS_ESCOLAR.map(({ tipo, etiqueta, placeholder }) => `
      <div class="escolar-plato">
        <span class="escolar-tipo">${etiqueta}</span>
        <label class="icono-cat" title="Cambiar categoría">
          <span class="icono-cat-emoji">❔</span>
          <select class="escolar-cat" data-dia="${dia}" data-tipo="${tipo}" aria-label="Categoría">${opcionesCategoriaEscolar(tipo)}</select>
        </label>
        <input type="text" class="escolar-nombre" data-dia="${dia}" data-tipo="${tipo}" placeholder="${placeholder}" />
        ${tipo === "segundo" ? `<input type="text" class="escolar-guarnicion" data-dia="${dia}" data-tipo="segundo" placeholder="Guarnición" />` : ""}
      </div>
    `).join("");
    fila.innerHTML = `
      <div class="escolar-dia">${DIA_LABEL[dia]} <span class="hint escolar-fecha" data-dia="${dia}"></span></div>
      ${lineas}
    `;
    cont.appendChild(fila);
  }
}

function escolarDiaVacio() {
  return {
    primero: { nombre: "", categoria: "" },
    segundo: { nombre: "", categoria: "", guarnicion: "" },
    postre: { nombre: "", categoria: "" },
  };
}

// Formatos antiguos de menuEscolar[dia]: un string con la categoría, o
// { categoria, texto } con los platos en texto libre.
function normalizarEscolarDia(valor) {
  const vacio = escolarDiaVacio();
  if (!valor) return vacio;
  if (typeof valor === "string") {
    vacio.primero.categoria = valor;
    return vacio;
  }
  if (valor.primero || valor.segundo || valor.postre) {
    return {
      primero: { ...vacio.primero, ...valor.primero },
      segundo: { ...vacio.segundo, ...valor.segundo },
      postre: { ...vacio.postre, ...valor.postre },
    };
  }
  if (valor.texto) return estructurarLineas(valor.texto.split("\n").map((s) => s.trim()).filter(Boolean));
  vacio.primero.categoria = valor.categoria || "";
  return vacio;
}

function leerMenuEscolar() {
  const out = {};
  for (const dia of DIAS_ESCOLAR) {
    const dato = escolarDiaVacio();
    for (const { tipo } of TIPOS_ESCOLAR) {
      dato[tipo].nombre = campoEscolar(dia, tipo, "escolar-nombre")?.value.trim() || "";
      dato[tipo].categoria = campoEscolar(dia, tipo, "escolar-cat")?.value || "";
    }
    dato.segundo.guarnicion = campoEscolar(dia, "segundo", "escolar-guarnicion")?.value.trim() || "";
    out[dia] = dato;
  }
  return out;
}

function aplicarMenuEscolarAlFormulario(menuEscolar) {
  const semanaId = document.getElementById("week-start").value;
  DIAS_ESCOLAR.forEach((dia, i) => {
    const dato = normalizarEscolarDia(menuEscolar?.[dia]);
    for (const { tipo } of TIPOS_ESCOLAR) {
      const nombre = campoEscolar(dia, tipo, "escolar-nombre");
      const cat = campoEscolar(dia, tipo, "escolar-cat");
      if (nombre) nombre.value = dato[tipo].nombre;
      if (cat) {
        cat.value = dato[tipo].categoria;
        cat.dataset.manual = "";
        sincronizarIconoEscolar(cat);
      }
    }
    const guarnicion = campoEscolar(dia, "segundo", "escolar-guarnicion");
    if (guarnicion) guarnicion.value = dato.segundo.guarnicion;

    const fecha = document.querySelector(`#menu-escolar-grid .escolar-fecha[data-dia="${dia}"]`);
    if (fecha && semanaId) {
      fecha.textContent = parseISO(sumarDias(semanaId, i)).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
    }
  });
}

function initMenuEscolarPersistence() {
  document.getElementById("menu-escolar-grid").addEventListener("change", async (e) => {
    const el = e.target;
    if (el.classList.contains("escolar-cat")) {
      el.dataset.manual = "1";
      sincronizarIconoEscolar(el);
    }
    // Al escribir el nombre se deduce el icono, salvo que se haya elegido a mano.
    if (el.classList.contains("escolar-nombre")) {
      const cat = campoEscolar(el.dataset.dia, el.dataset.tipo, "escolar-cat");
      if (cat && cat.dataset.manual !== "1") {
        cat.value = el.dataset.tipo === "postre" ? categorizarPostre(el.value) : categorizarPlato(el.value);
        sincronizarIconoEscolar(cat);
      }
    }
    await persistirMenuActual();
    renderMenuGrid();
  });
}

// ---------- pestaña "Menú semanal": calendario ----------

// ---------- navegador de semanas (compartido por Menú y Compra) ----------

function semanaSeleccionada() {
  return document.getElementById("week-start").value || toISO(mondayOf(new Date()));
}

function etiquetaSemana(lunes) {
  const ini = parseISO(lunes);
  const fin = parseISO(sumarDias(lunes, 6));
  const mes = (d) => d.toLocaleDateString("es-ES", { month: "long" });
  const texto = ini.getMonth() === fin.getMonth()
    ? `${ini.getDate()} – ${fin.getDate()} de ${mes(fin)}`
    : `${ini.getDate()} de ${mes(ini)} – ${fin.getDate()} de ${mes(fin)}`;
  return texto;
}

// Cualquier fecha se lleva al lunes de su semana; se actualizan los dos
// selectores y se recarga la pestaña que esté a la vista.
function cambiarSemana(fechaISO, recargar = true) {
  const lunes = toISO(mondayOf(parseISO(fechaISO)));
  for (const id of ["week-start", "compra-week-start"]) document.getElementById(id).value = lunes;
  document.querySelectorAll(".semana-etiqueta").forEach((el) => (el.textContent = etiquetaSemana(lunes)));
  // "Esta semana" solo hace falta cuando se está viendo otra semana.
  const esActual = lunes === toISO(mondayOf(new Date()));
  document.querySelectorAll('.semana-nav [data-mover="0"]').forEach((b) => (b.hidden = esActual));
  diaMenuActivo = null;
  if (!recargar) return;
  if (!document.getElementById("tab-menu").hidden) renderMenuTab();
  if (!document.getElementById("tab-compra").hidden) recalcularCompra();
}

function initNavegadorSemanas() {
  cambiarSemana(toISO(new Date()), false);
  document.querySelectorAll(".semana-nav").forEach((nav) => {
    nav.querySelector('input[type="date"]').addEventListener("change", (e) => cambiarSemana(e.target.value || toISO(new Date())));
    nav.querySelectorAll("[data-mover]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mover = Number(btn.dataset.mover);
        cambiarSemana(mover === 0 ? toISO(new Date()) : sumarDias(semanaSeleccionada(), 7 * mover));
      });
    });
  });
}

async function renderMenuTab() {
  const semanaId = document.getElementById("week-start").value || toISO(mondayOf(new Date()));
  const menu = await obtenerMenuNormalizado(semanaId);
  menuActualDias = menu?.dias || diasVacios();
  aplicarMenuEscolarAlFormulario(menu?.menuEscolar);
  renderMenuGrid();
  if (menu?.dias) renderResumenCuotas(menuActualDias);
  else document.getElementById("menu-resumen").hidden = true;
  ocultarAvisos();
}

// ---------- Menú en el móvil: un día cada vez ----------
// En pantallas estrechas la rejilla muestra solo el día elegido en la tira
// de días (L M X J V S D), y se cambia de día deslizando a los lados. En el
// ordenador se ve la semana entera (la tira y el filtro se ocultan por CSS).

let diaMenuActivo = null;

const INICIAL_DIA = { lunes: "L", martes: "M", miercoles: "X", jueves: "J", viernes: "V", sabado: "S", domingo: "D" };

function diaInicialMenu() {
  const semanaId = document.getElementById("week-start").value;
  const hoy = toISO(new Date());
  const indice = DIAS.findIndex((_, i) => sumarDias(semanaId, i) === hoy);
  return indice >= 0 ? DIAS[indice] : "lunes";
}

function renderTiraDias() {
  const tira = document.getElementById("menu-dias-tira");
  const grid = document.getElementById("menu-grid");
  const semanaId = document.getElementById("week-start").value;
  if (!diaMenuActivo) diaMenuActivo = diaInicialMenu();
  const hoy = toISO(new Date());
  tira.innerHTML = DIAS.map((dia, i) => {
    const fecha = sumarDias(semanaId, i);
    const clases = ["dia-chip", dia === diaMenuActivo ? "activo" : "", fecha === hoy ? "hoy" : ""].join(" ");
    return `<button type="button" class="${clases}" data-dia="${dia}">${INICIAL_DIA[dia]}<b>${parseISO(fecha).getDate()}</b></button>`;
  }).join("");
  grid.dataset.diaActivo = diaMenuActivo;
  tira.querySelectorAll(".dia-chip").forEach((btn) => btn.addEventListener("click", () => elegirDiaMenu(btn.dataset.dia)));
}

function elegirDiaMenu(dia) {
  diaMenuActivo = dia;
  renderTiraDias();
}

// ---------- cambiar de pantalla deslizando el dedo (móvil) ----------

function irAPantalla(direccion) {
  const botones = [...document.querySelectorAll(".tab-btn")];
  const actual = botones.findIndex((b) => b.classList.contains("active"));
  const destino = botones[actual + direccion];
  if (!destino) return;
  destino.click();
  window.scrollTo({ top: 0 });
  const panel = document.getElementById(`tab-${destino.dataset.tab}`);
  panel.classList.remove("entra-desde-der", "entra-desde-izq");
  void panel.offsetWidth; // reinicia la animación
  panel.classList.add(direccion > 0 ? "entra-desde-der" : "entra-desde-izq");
}

// ¿El gesto empieza en algo que ya usa el dedo en horizontal? (campos,
// franjas con desplazamiento lateral, el menú por días, ventanas abiertas)
function gestoReservado(el) {
  if (document.querySelector(".modal-overlay:not([hidden])")) return true;
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.matches?.("input, textarea, select, #menu-grid, #barcode-reader")) return true;
    if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
  }
  return false;
}

function initDeslizarPantallas() {
  const movil = { get matches() { return matchMedia("(max-width: 760px)").matches || TABLET_APAISADA.matches; } };
  let inicio = null;
  document.addEventListener("touchstart", (e) => {
    inicio = null;
    if (!movil.matches || e.touches.length !== 1 || document.querySelector(".tabs")?.hidden) return;
    if (gestoReservado(e.target)) return;
    inicio = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (!inicio) return;
    const dx = e.changedTouches[0].clientX - inicio.x;
    const dy = e.changedTouches[0].clientY - inicio.y;
    const rapido = Date.now() - inicio.t < 500;
    inicio = null;
    // Horizontal claro: largo, o corto pero rápido; y bastante más lateral que vertical.
    if (Math.abs(dx) < (rapido ? 50 : 90) || Math.abs(dx) < Math.abs(dy) * 1.8) return;
    irAPantalla(dx < 0 ? 1 : -1);
  }, { passive: true });
}

function initDeslizarDias() {
  const grid = document.getElementById("menu-grid");
  let inicioX = null;
  let inicioY = null;
  grid.addEventListener("touchstart", (e) => {
    inicioX = e.touches[0].clientX;
    inicioY = e.touches[0].clientY;
  }, { passive: true });
  grid.addEventListener("touchend", (e) => {
    if (inicioX === null) return;
    const dx = e.changedTouches[0].clientX - inicioX;
    const dy = e.changedTouches[0].clientY - inicioY;
    inicioX = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const i = DIAS.indexOf(diaMenuActivo);
    const siguiente = DIAS[Math.min(DIAS.length - 1, Math.max(0, i + (dx < 0 ? 1 : -1)))];
    if (siguiente !== diaMenuActivo) elegirDiaMenu(siguiente);
    else irAPantalla(dx < 0 ? 1 : -1);
  }, { passive: true });
}

// Rejilla semanal: una fila por día con tres bloques (cole, comida y cena)
// en el mismo formato de líneas 1º / 2º / postre. Al ser una rejilla de
// filas y columnas reales, los bloques de un mismo día quedan alineados.
function renderMenuGrid() {
  const grid = document.getElementById("menu-grid");
  const escolar = leerMenuEscolar();
  const semanaId = document.getElementById("week-start").value;

  const cabecera = `
    <div class="menu-cabecera"></div>
    <div class="menu-cabecera cab-cole">${BLOQUE.cole.icono} ${BLOQUE.cole.titulo}</div>
    <div class="menu-cabecera cab-comida">${BLOQUE.comida.icono} ${BLOQUE.comida.titulo}</div>
    <div class="menu-cabecera cab-cena">${BLOQUE.cena.icono} ${BLOQUE.cena.titulo}</div>
  `;

  const filas = DIAS.map((dia, i) => {
    const fecha = semanaId ? parseISO(sumarDias(semanaId, i)).toLocaleDateString("es-ES", { day: "numeric", month: "short" }) : "";
    const opcionesIntercambio = DIAS.filter((d) => d !== dia).map((d) => `<option value="${d}">${DIA_LABEL[d]}</option>`).join("");
    const cole = DIAS_ESCOLAR.includes(dia)
      ? bloqueColeHTML(escolar[dia])
      : `<div class="menu-bloque bloque-cole bloque-fuera">${tituloBloque("cole")}<p class="hint">No hay cole</p></div>`;
    return `
      <div class="menu-dia">
        <span class="menu-dia-nombre">${DIA_LABEL[dia]}</span>
        <span class="hint">${fecha}</span>
        <select class="select-intercambiar" data-dia="${dia}"><option value="">Cambiar día…</option>${opcionesIntercambio}</select>
      </div>
      ${cole}
      ${bloqueCasaHTML(dia, "comida", menuActualDias?.[dia]?.comida, true)}
      ${bloqueCasaHTML(dia, "cena", menuActualDias?.[dia]?.cena, true)}
    `;
  }).join("");

  grid.innerHTML = cabecera + filas;

  // Cada día ocupa 4 celdas (día, cole, comida, cena) tras las 4 de cabecera;
  // se marcan con su día para poder mostrar un solo día en el móvil.
  [...grid.children].slice(4).forEach((celda, i) => (celda.dataset.dia = DIAS[Math.floor(i / 4)]));
  const hoyISO = toISO(new Date());
  const diaHoy = DIAS.find((d, i) => semanaId && sumarDias(semanaId, i) === hoyISO);
  if (diaHoy) grid.querySelectorAll(`[data-dia="${diaHoy}"]`).forEach((celda) => celda.classList.add("es-hoy"));
  renderTiraDias();

  grid.querySelectorAll(".btn-regenerar-plato").forEach((btn) => {
    btn.addEventListener("click", () => regenerarHueco(btn, btn.dataset.dia, btn.dataset.comida, btn.dataset.curso));
  });
  grid.querySelectorAll(".btn-quitar-plato").forEach((btn) => {
    btn.addEventListener("click", () => ponerPlato(btn.dataset.dia, btn.dataset.comida, btn.dataset.curso, null));
  });
  grid.querySelectorAll(".select-add-plato").forEach((sel) => {
    sel.addEventListener("change", () => {
      if (sel.value) ponerPlato(sel.dataset.dia, sel.dataset.comida, sel.dataset.curso, sel.value);
    });
  });
  grid.querySelectorAll(".select-intercambiar").forEach((sel) => {
    sel.addEventListener("change", async () => {
      if (!sel.value) return;
      const dia = sel.dataset.dia;
      const otro = sel.value;
      const ok = await confirmDialog(`¿Intercambiar la comida y la cena de ${DIA_LABEL[dia]} con las de ${DIA_LABEL[otro]}?`);
      if (ok) {
        const tmp = menuActualDias[dia];
        menuActualDias[dia] = menuActualDias[otro];
        menuActualDias[otro] = tmp;
        await persistirMenuActual();
        renderResumenCuotas(menuActualDias);
      }
      renderMenuGrid();
    });
  });
}

async function persistirMenuActual() {
  const semanaId = document.getElementById("week-start").value;
  if (!menuActualDias) menuActualDias = (await obtenerMenuNormalizado(semanaId))?.dias || diasVacios();
  await guardarMenu(semanaId, { dias: menuActualDias, menuEscolar: leerMenuEscolar() });
}

async function ponerPlato(dia, comida, curso, platoId) {
  menuActualDias[dia][comida][curso] = platoId;
  await persistirMenuActual();
  renderMenuGrid();
  renderResumenCuotas(menuActualDias);
}

// Cambia un solo plato por otro que cumpla las mismas reglas que el
// generador, teniendo en cuenta el resto del menú de la semana.
async function regenerarHueco(boton, dia, comida, curso) {
  boton.disabled = true;
  boton.classList.add("girando");
  try {
    if (!restriccionesCache) restriccionesCache = restriccionesPorDefecto();
    const semanaId = document.getElementById("week-start").value || toISO(mondayOf(new Date()));
    const historial = await historialDePlatos(semanaId, Math.max(8, restriccionesCache.semanasSinRepetir ?? 3));
    const { platoId, avisos } = regenerarPlato(platosParaMenu(), restriccionesCache, leerMenuEscolar(), semanaId, historial, menuActualDias, { dia, comida, curso });
    if (!platoId) {
      showToast("No hay otra receta de ese tipo en el catálogo.", "error");
      return;
    }
    await ponerPlato(dia, comida, curso, platoId);
    const nombre = platoDeId(platoId)?.nombre || "";
    if (avisos.length) showToast(`Cambiado por «${nombre}». ${avisos.join(" ")}`, "info");
    else showToast(`Cambiado por «${nombre}».`, "success");
  } finally {
    boton.disabled = false;
    boton.classList.remove("girando");
  }
}

function renderResumenCuotas(dias) {
  const conteo = {};
  for (const dia of DIAS) {
    for (const comida of COMIDAS) {
      for (const id of idsDeComida(dias[dia]?.[comida])) {
        const plato = platoDeId(id);
        if (plato) conteo[plato.categoria] = (conteo[plato.categoria] || 0) + 1;
      }
    }
  }
  const resumen = document.getElementById("menu-resumen");
  const entradas = Object.entries(conteo);
  if (entradas.length === 0) {
    resumen.hidden = true;
    return;
  }
  resumen.hidden = false;
  resumen.innerHTML = entradas.map(([cat, n]) => `<span class="quota-pill">${categoriaTexto(cat)}: ${n}</span>`).join("");
}

function mostrarAvisos(warnings) {
  const banner = document.getElementById("menu-avisos");
  if (!warnings.length) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  banner.innerHTML = `<strong>Avisos del generador:</strong><ul>${warnings.map((w) => `<li>${w}</li>`).join("")}</ul>`;
}

function ocultarAvisos() {
  document.getElementById("menu-avisos").hidden = true;
}

// Cuántas semanas hace que salió cada plato (1 = la semana anterior), según
// los menús guardados. La semana que se genera no cuenta, así que regenerarla
// no penaliza los platos descartados, y los cambios hechos a mano sí cuentan.
async function historialDePlatos(semanaId, semanas) {
  const menus = await Promise.all(
    Array.from({ length: semanas }, (_, i) => obtenerMenuNormalizado(sumarDias(semanaId, -7 * (i + 1))).catch(() => null))
  );
  const hace = {};
  menus.forEach((menu, i) => {
    for (const dia of DIAS) {
      for (const comida of COMIDAS) {
        for (const idGuardado of idsDeComida(menu?.dias?.[dia]?.[comida])) {
          const id = platoDeId(idGuardado)?.id || idGuardado; // recetas agrupadas: su id actual
          if (!(id in hace)) hace[id] = i + 1;
        }
      }
    }
  });
  return hace;
}

function initGenerarMenu() {
  document.getElementById("btn-generar").addEventListener("click", async () => {
    if (!restriccionesCache) restriccionesCache = restriccionesPorDefecto();
    const semanaId = document.getElementById("week-start").value || toISO(mondayOf(new Date()));

    const existente = await obtenerMenuNormalizado(semanaId);
    const yaHabiaAlgo = existente?.dias && Object.values(existente.dias).some((d) => idsDeComida(d.comida).length || idsDeComida(d.cena).length);
    if (yaHabiaAlgo) {
      const ok = await confirmDialog("Ya hay un menú generado para esta semana. ¿Quieres sobrescribirlo?");
      if (!ok) return;
    }

    const menuEscolar = leerMenuEscolar();
    const historial = await historialDePlatos(semanaId, Math.max(8, restriccionesCache.semanasSinRepetir ?? 3));
    const { dias, warnings } = generarMenu(platosParaMenu(), restriccionesCache, menuEscolar, semanaId, historial);
    menuActualDias = dias;
    await guardarMenu(semanaId, { dias, menuEscolar });
    renderMenuGrid();
    renderResumenCuotas(dias);
    mostrarAvisos(warnings);
    showToast("Menú generado.", "success");
  });
}

function initImprimir() {
  document.getElementById("btn-imprimir").addEventListener("click", () => window.print());
}

// ---------- formularios desplegables (botón + de Recetas y Despensa) ----------

const PANELES = {
  "panel-plato": { titulos: ["Nueva receta", "Editar receta"], limpiar: () => resetFormPlato(), foco: "plato-nombre" },
  "panel-inventario": { titulos: ["Añadir a la despensa", "Editar producto"], limpiar: () => resetFormInventario(), foco: "inv-nombre" },
};

function abrirPanel(id, editando = false) {
  const panel = document.getElementById(id);
  panel.hidden = false;
  document.getElementById(`${id}-titulo`).textContent = PANELES[id].titulos[editando ? 1 : 0];
  document.querySelector(`.fab[data-panel="${id}"]`)?.classList.add("abierto");
  // Arriba del todo, justo debajo de la cabecera fija.
  const cabecera = document.querySelector(".app-header")?.offsetHeight || 0;
  window.scrollTo({ top: panel.getBoundingClientRect().top + window.scrollY - cabecera - 12, behavior: "smooth" });
  if (!editando) document.getElementById(PANELES[id].foco)?.focus({ preventScroll: true });
}

function cerrarPanel(id) {
  document.getElementById(id).hidden = true;
  document.querySelector(`.fab[data-panel="${id}"]`)?.classList.remove("abierto");
  PANELES[id].limpiar();
}

function initPaneles() {
  document.querySelectorAll(".fab[data-panel]").forEach((fab) => {
    fab.addEventListener("click", () => {
      const id = fab.dataset.panel;
      if (document.getElementById(id).hidden) abrirPanel(id);
      else cerrarPanel(id);
    });
  });
  document.querySelectorAll("[data-cerrar-panel]").forEach((btn) => {
    btn.addEventListener("click", () => cerrarPanel(btn.dataset.cerrarPanel));
  });
}

// ---------- pestaña "Despensa" (antes Inventario) ----------

function initFormInventario() {
  const form = document.getElementById("form-inventario");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nombreTexto = document.getElementById("inv-nombre").value.trim();
    const alimento = await resolverAlimento(nombreTexto);
    if (!alimento) return;
    const item = {
      id: document.getElementById("inv-id").value || null,
      alimentoId: alimento.id,
      nombre: alimento.nombre,
      cantidad: document.getElementById("inv-cantidad").value ? Number(document.getElementById("inv-cantidad").value) : null,
      unidad: document.getElementById("inv-unidad").value.trim(),
      ubicacion: document.getElementById("inv-ubicacion").value,
      detalle: document.getElementById("inv-detalle").value.trim(),
      codigoBarras: document.getElementById("inv-codigo").value || null,
      actualizado: toISO(new Date()),
    };
    await guardarItemInventario(item);
    cerrarPanel("panel-inventario");
    inventarioCache = await listarInventario();
    renderInventarioList();
    buildAlimentosConocidos();
    showToast(`"${item.nombre}" guardado en la despensa.`, "success");
  });

  document.getElementById("btn-cancelar-inventario").addEventListener("click", () => cerrarPanel("panel-inventario"));
  document.getElementById("filtro-inventario").addEventListener("input", renderInventarioList);

  document.querySelectorAll("[data-agrupar]").forEach((btn) => {
    btn.addEventListener("click", () => {
      agruparInventario = btn.dataset.agrupar;
      try { localStorage.setItem("fame-agrupar-inventario", agruparInventario); } catch (e) {}
      renderInventarioList();
    });
  });
}

function resetFormInventario() {
  document.getElementById("form-inventario").reset();
  document.getElementById("inv-id").value = "";
  document.getElementById("inv-codigo").value = "";
  document.getElementById("btn-cancelar-inventario").hidden = true;
}

function cargarItemEnForm(item) {
  document.getElementById("inv-id").value = item.id;
  document.getElementById("inv-nombre").value = item.nombre || "";
  document.getElementById("inv-cantidad").value = item.cantidad ?? "";
  document.getElementById("inv-unidad").value = item.unidad || "";
  document.getElementById("inv-ubicacion").value = item.ubicacion || "nevera";
  document.getElementById("inv-detalle").value = item.detalle || "";
  document.getElementById("inv-codigo").value = item.codigoBarras || "";
  document.getElementById("btn-cancelar-inventario").hidden = false;
  document.querySelector('[data-tab="inventario"]').click();
  abrirPanel("panel-inventario", true);
}

function categoriaInventario(item) {
  const alimento = alimentosCache.find((a) => a.id === item.alimentoId);
  const id = alimento?.seccion || seccionPorNombre(item.nombre);
  return SECCIONES.some((s) => s.id === id) ? id : "otros";
}

// Cuánto suman/restan los botones − y + según la unidad.
function pasoCantidad(unidad) {
  const u = (unidad || "").toLowerCase().trim();
  if (["g", "gr", "gramos", "ml"].includes(u)) return 100;
  if (["kg", "l", "litro", "litros"].includes(u)) return 0.5;
  return 1;
}

function textoCantidad(item) {
  if (item.cantidad == null) return "–";
  const n = Math.round(item.cantidad * 100) / 100;
  return `${n.toLocaleString("es-ES")}${item.unidad ? ` ${item.unidad}` : ""}`;
}

// Los clics seguidos en − / + se guardan una sola vez al parar.
const guardadosPendientesInventario = new Map();
function cambiarCantidadInventario(item, signo, span) {
  const paso = pasoCantidad(item.unidad);
  item.cantidad = Math.max(0, Math.round(((item.cantidad || 0) + signo * paso) * 100) / 100);
  span.textContent = textoCantidad(item);
  span.closest("li").classList.toggle("inv-agotado", item.cantidad === 0);
  clearTimeout(guardadosPendientesInventario.get(item.id));
  guardadosPendientesInventario.set(
    item.id,
    setTimeout(() => {
      guardadosPendientesInventario.delete(item.id);
      guardarItemInventario({ ...item, actualizado: toISO(new Date()) });
    }, 600)
  );
}

function itemInventarioLi(item, mostrarUbicacion) {
  const meta = [mostrarUbicacion ? UBICACION_LABEL[item.ubicacion] || "" : "", item.detalle || ""].filter(Boolean).join(" · ");
  const li = document.createElement("li");
  li.className = "inv-item" + (item.cantidad === 0 ? " inv-agotado" : "");
  li.innerHTML = `
    <div class="inv-info">
      <strong>${escapeHTML(item.nombre)}</strong>
      ${meta ? `<div class="plato-meta hint">${escapeHTML(meta)}</div>` : ""}
    </div>
    <div class="inv-stepper">
      <button type="button" data-action="menos" title="Quitar" aria-label="Quitar">−</button>
      <span class="inv-cantidad">${escapeHTML(textoCantidad(item))}</span>
      <button type="button" data-action="mas" title="Añadir" aria-label="Añadir">+</button>
    </div>
    <div class="plato-actions">
      <button data-action="editar" title="Editar">${icono("lapiz")}</button>
      <button data-action="borrar" title="Borrar">${icono("papelera")}</button>
    </div>
  `;
  const span = li.querySelector(".inv-cantidad");
  li.querySelector('[data-action="menos"]').addEventListener("click", () => cambiarCantidadInventario(item, -1, span));
  li.querySelector('[data-action="mas"]').addEventListener("click", () => cambiarCantidadInventario(item, 1, span));
  li.querySelector('[data-action="editar"]').addEventListener("click", () => cargarItemEnForm(item));
  li.querySelector('[data-action="borrar"]').addEventListener("click", async () => {
    const ok = await confirmDialog(`¿Borrar "${item.nombre}" de la despensa?`);
    if (!ok) return;
    // Un guardado pendiente de − / + no debe llegar después del borrado.
    clearTimeout(guardadosPendientesInventario.get(item.id));
    guardadosPendientesInventario.delete(item.id);
    try {
      await borrarItemInventario(item.id);
    } catch (e) {
      showToast(`No se ha podido borrar "${item.nombre}": ${e.message}`, "error");
      return;
    }
    // Se quita de la lista al momento, sin esperar a releer del servidor.
    inventarioCache = inventarioCache.filter((i) => i.id !== item.id);
    renderInventarioList();
    showToast(`"${item.nombre}" borrado.`, "success");
  });
  return li;
}

// Bloques por categoría (en el orden de las secciones del súper).
function bloquesPorCategoria(items, mostrarUbicacion) {
  const frag = document.createDocumentFragment();
  for (const sec of SECCIONES) {
    const deSec = items.filter((i) => categoriaInventario(i) === sec.id).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    if (!deSec.length) continue;
    const bloque = document.createElement("div");
    bloque.className = "platos-seccion";
    bloque.innerHTML = `<h4 class="platos-seccion-titulo">${sec.icono} ${sec.nombre} <span class="hint">(${deSec.length})</span></h4><ul class="platos-lista"></ul>`;
    const ul = bloque.querySelector("ul");
    for (const item of deSec) ul.appendChild(itemInventarioLi(item, mostrarUbicacion));
    frag.appendChild(bloque);
  }
  return frag;
}

function renderInventarioList() {
  const contenedor = document.getElementById("lista-inventario");
  if (!contenedor) return;
  document.querySelectorAll("[data-agrupar]").forEach((b) => b.classList.toggle("active", b.dataset.agrupar === agruparInventario));
  const texto = document.getElementById("filtro-inventario").value.trim().toLowerCase();
  contenedor.innerHTML = "";

  const filtrados = inventarioCache.filter((i) => !texto || i.nombre.toLowerCase().includes(texto));

  if (filtrados.length === 0) {
    contenedor.innerHTML = `<div class="empty-state"><span class="empty-icono">${icono("nevera")}</span><p>${inventarioCache.length === 0 ? "La despensa está vacía. Pulsa + para añadir lo que tienes en casa." : "No hay productos que coincidan."}</p></div>`;
    return;
  }

  if (agruparInventario === "categoria") {
    contenedor.appendChild(bloquesPorCategoria(filtrados, true));
    return;
  }

  const ubicaciones = Object.keys(UBICACION_LABEL);
  for (const ubic of ubicaciones) {
    // Lo que no tenga ubicación conocida se muestra con la primera (nevera).
    const items = filtrados.filter((i) => (ubicaciones.includes(i.ubicacion) ? i.ubicacion : ubicaciones[0]) === ubic);
    if (items.length === 0) continue;
    const grupo = document.createElement("section");
    grupo.className = "inv-ubicacion";
    grupo.innerHTML = `<h3 class="inv-ubicacion-titulo">${UBICACION_LABEL[ubic]} <span class="hint">${items.length}</span></h3>`;
    grupo.appendChild(bloquesPorCategoria(items, false));
    contenedor.appendChild(grupo);
  }
}

// ---------- pestaña "Compra" ----------

// Ingredientes de todos los platos del menú de esa semana (uno por cada vez
// que aparecen); agruparCompra() los junta por alimento y suma cantidades.
function usosDelMenu(diasMenu) {
  const usos = [];
  for (const dia of DIAS) {
    for (const comida of COMIDAS) {
      for (const platoId of idsDeComida(diasMenu?.[dia]?.[comida])) {
        const plato = platoDeId(platoId);
        if (!plato) continue;
        for (const ingRaw of plato.ingredientes || []) {
          const ing = normalizarIngrediente(ingRaw);
          if (!ing.nombre) continue;
          usos.push({
            alimentoId: typeof ingRaw === "object" ? ingRaw.alimentoId : null,
            nombre: ing.nombre,
            cantidad: ing.cantidad,
            unidad: ing.unidad,
            plato: plato.nombre,
          });
        }
      }
    }
  }
  return usos;
}

function initCompra() {
  document.getElementById("btn-recalcular-compra").addEventListener("click", recalcularCompra);

  document.getElementById("form-extra-compra").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nombreTexto = document.getElementById("extra-nombre").value.trim();
    if (!nombreTexto) return;
    const alimento = await resolverAlimento(nombreTexto);
    const cantidadTexto = document.getElementById("extra-cantidad").value;
    compraDoc.extras.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      alimentoId: alimento?.id || null,
      nombre: alimento?.nombre || nombreTexto,
      cantidad: cantidadTexto ? Number(cantidadTexto) : null,
      unidad: document.getElementById("extra-unidad").value.trim(),
    });
    guardarListaCompra(compraSemanaId, compraDoc);
    document.getElementById("form-extra-compra").reset();
    renderListaCompra();
    buildAlimentosConocidos();
  });
}

async function recalcularCompra() {
  const semanaId = semanaSeleccionada();
  compraSemanaId = semanaId;
  const menu = await obtenerMenuNormalizado(semanaId);
  compraUsos = usosDelMenu(menu?.dias || diasVacios());
  const guardado = (await obtenerListaCompra(semanaId)) || (await obtenerListaCompra(sumarDias(semanaId, -1)));
  compraDoc = { marcados: {}, extras: [], ...guardado };
  renderListaCompra();
}

function notaEntrada(e) {
  const partes = [];
  const comprar = formatearCantidades(e.aComprar);
  const tengo = formatearCantidades(e.disponible);
  if (e.cubierto) partes.push(`ya tienes suficiente (${tengo})`);
  else {
    if (comprar) partes.push(`<strong>${comprar}</strong>`);
    if (e.sinCantidad) partes.push(comprar ? "+ cantidad sin indicar" : "cantidad sin indicar");
    if (tengo) partes.push(`(tienes ${tengo} en casa)`);
  }
  return partes.join(" ");
}

// ---------- comprar online: enlace a la búsqueda de cada producto ----------

// Solo supermercados que venden alimentación online y aceptan la búsqueda en
// la dirección (Lidl no vende comida online en España).
const TIENDAS_ONLINE = {
  mercadona: { nombre: "Mercadona", inicio: "https://tienda.mercadona.es/", buscar: (q) => `https://tienda.mercadona.es/search-results?query=${encodeURIComponent(q)}` },
  dia: { nombre: "DIA", inicio: "https://www.dia.es/", buscar: (q) => `https://www.dia.es/search?q=${encodeURIComponent(q)}` },
};

let tiendaOnline = (() => {
  try { return localStorage.getItem("fame-tienda-online") || ""; } catch (e) { return ""; }
})();

function initTiendaOnline() {
  const pintar = () =>
    document.querySelectorAll("[data-tienda]").forEach((b) => b.classList.toggle("active", b.dataset.tienda === tiendaOnline));
  document.querySelectorAll("[data-tienda]").forEach((btn) => {
    btn.addEventListener("click", () => {
      tiendaOnline = btn.dataset.tienda;
      try { localStorage.setItem("fame-tienda-online", tiendaOnline); } catch (e) {}
      pintar();
      renderListaCompra();
    });
  });
  pintar();
  initMercadona();
}

// ---------- Mercadona: producto concreto de cada alimento, envases y total ----------

let catalogoMercadona = null; // { productos, porId, fecha }
let cargandoMercadona = null; // promesa en curso
let errorMercadona = "";
const leerLocal = (clave) => {
  try { return localStorage.getItem(clave) || ""; } catch (e) { return ""; }
};
const guardarLocal = (clave, valor) => {
  try { localStorage.setItem(clave, valor); } catch (e) {}
};

// ---------- modo compra: los pendientes de uno en uno ----------
//
// Abre cada producto en la tienda online; al volver a Fame se da por añadido
// al carro, se marca y se pasa al siguiente (con opción de deshacer).

let entradasCompra = [];
let modoCompra = null; // { claves, i, abierto: clave abierta en la tienda, ultimo: clave recién marcada }

// Orden de las categorías de la web de Mercadona (el del propio catálogo), para
// recorrer la lista como sus pasillos; lo que no tiene producto va al final.
function ordenModoCompra(pendientes) {
  const ordenSeccion = (e) => SECCIONES.findIndex((s) => s.id === e.seccion);
  if (tiendaOnline !== "mercadona" || !catalogoMercadona) {
    return pendientes.sort((a, b) => ordenSeccion(a) - ordenSeccion(b) || a.nombre.localeCompare(b.nombre, "es"));
  }
  const ordenCategoria = new Map();
  for (const p of catalogoMercadona.productos) if (!ordenCategoria.has(p.c)) ordenCategoria.set(p.c, ordenCategoria.size);
  const clave = (e) => {
    const p = productoMercadona(e);
    return p ? ordenCategoria.get(p.c) ?? 900 : 1000 + ordenSeccion(e);
  };
  return pendientes.sort((a, b) => clave(a) - clave(b) || a.nombre.localeCompare(b.nombre, "es"));
}

function abrirModoCompra() {
  const pendientes = entradasCompra.filter((e) => !e.cubierto && !compraDoc.marcados[e.clave]);
  if (!pendientes.length) return;
  modoCompra = { claves: ordenModoCompra(pendientes).map((e) => e.clave), i: 0, abierto: null, ultimo: null };
  document.getElementById("modo-compra").hidden = false;
  pintarModoCompra();
}

function cerrarModoCompra() {
  modoCompra = null;
  document.getElementById("modo-compra").hidden = true;
}

function marcarCompra(clave, valor) {
  compraDoc.marcados[clave] = valor;
  guardarListaCompra(compraSemanaId, compraDoc);
  renderListaCompra();
}

// Siguiente pendiente a partir de la posición actual (se salta lo ya marcado).
function avanzarModoCompra(desde) {
  const { claves } = modoCompra;
  let i = desde;
  while (i < claves.length && compraDoc.marcados[claves[i]]) i++;
  modoCompra.i = i;
}

function pintarModoCompra() {
  const card = document.getElementById("modo-compra-card");
  if (!modoCompra || !card) return;
  const tienda = TIENDAS_ONLINE[tiendaOnline];
  const { claves, i, ultimo } = modoCompra;
  const hechos = claves.filter((c) => compraDoc.marcados[c]).length;
  const porcentaje = Math.round((hechos / claves.length) * 100);
  const nombreUltimo = ultimo && entradasCompra.find((e) => e.clave === ultimo)?.nombre;
  const avisoUltimo = nombreUltimo
    ? `<p class="mc-hecho">${icono("hoy")} «${escapeHTML(nombreUltimo)}» añadido <button type="button" class="btn-ghost btn-small" data-mc="deshacer">Deshacer</button></p>`
    : "";
  const cabecera = `
    <div class="mc-cabecera">
      <span class="hint">${hechos} de ${claves.length} en el carro</span>
      <button type="button" class="btn-ghost btn-small" data-mc="salir">Salir</button>
    </div>
    <div class="compra-progreso"><span style="width:${porcentaje}%"></span></div>
    ${avisoUltimo}`;

  const entrada = i < claves.length && entradasCompra.find((e) => e.clave === claves[i]);
  if (!entrada) {
    const total = tiendaOnline === "mercadona" ? totalMercadona(entradasCompra.filter((e) => claves.includes(e.clave))).total : 0;
    card.innerHTML = `${cabecera}
      <div class="mc-fin">
        <span class="empty-icono">${icono("carrito")}</span>
        <h3>Lista completa</h3>
        <p class="hint">${hechos === claves.length ? "Todo está en el carro." : `Te has saltado ${claves.length - hechos}; siguen pendientes en la lista.`}${total ? ` Total estimado: <strong>${euros(total)}</strong>.` : ""}</p>
        <a class="btn-primary mc-abrir" href="${tienda.inicio}" target="_blank" rel="noopener">Ir a ${tienda.nombre} a pagar</a>
        <button type="button" class="btn-ghost" data-mc="salir">Volver a la lista</button>
      </div>`;
  } else {
    const p = tiendaOnline === "mercadona" ? productoMercadona(entrada) : null;
    const falta = textoFalta(entrada.aComprar);
    let producto = "";
    if (p) {
      const { envases, exacto } = envasesNecesarios(entrada.aComprar, p);
      const foto = urlFoto(p, 240);
      producto = `
        <button type="button" class="mc-producto" data-mc="cambiar" title="Cambiar de producto">
          ${foto ? `<img src="${foto}" alt="" />` : ""}
          <span class="merc-texto">
            <span class="merc-nombre">${escapeHTML(p.n)}</span>
            <span class="hint">${escapeHTML(formatoProducto(p))}</span>
            <span class="mc-cantidad">Añade <strong>${envases}</strong> · ${euros(envases * p.p)}${exacto ? "" : " (revisa la cantidad)"}</span>
          </span>
        </button>`;
    } else if (tiendaOnline === "mercadona") {
      producto = `<button type="button" class="merc-elegir mc-elegir" data-mc="cambiar">${icono("buscar")} Elegir producto (si no, se abre la búsqueda)</button>`;
    }
    const url = p ? urlProducto(p) : tienda.buscar(entrada.nombre);
    card.innerHTML = `${cabecera}
      <div class="mc-paso">
        <span class="hint">${i + 1} de ${claves.length}</span>
        <h3 class="mc-nombre">${escapeHTML(entrada.nombre)}</h3>
        <p class="hint">${[falta && `Hace falta: ${escapeHTML(falta)}`, entrada.platos.length && `para: ${escapeHTML(entrada.platos.join(", "))}`].filter(Boolean).join(" · ")}</p>
        ${producto}
        <a class="btn-primary mc-abrir" data-mc="abrir" href="${url}" target="_blank" rel="noopener">${icono("carrito")} ${p ? "Abrir" : "Buscar"} en ${tienda.nombre}</a>
        <p class="hint mc-ayuda">Añádelo al carro allí y vuelve a Fame: lo marcaré y pasaré al siguiente.</p>
        <div class="mc-acciones">
          <button type="button" class="btn-ghost" data-mc="anterior" ${i === 0 ? "disabled" : ""}>${icono("izq")} Anterior</button>
          <button type="button" class="btn-ghost" data-mc="saltar">Saltar</button>
          <button type="button" class="btn-ghost" data-mc="hecho">Ya está ${icono("der")}</button>
        </div>
      </div>`;
  }

  card.querySelectorAll("[data-mc]").forEach((el) => {
    el.addEventListener("click", () => {
      const accion = el.dataset.mc;
      const actual = modoCompra.claves[modoCompra.i];
      if (accion === "salir") return cerrarModoCompra();
      if (accion === "abrir") {
        modoCompra.abierto = actual;
        return; // el enlace abre la tienda; al volver se marca (ver initModoCompra)
      }
      if (accion === "cambiar") return abrirSelectorMercadona(entradasCompra.find((e) => e.clave === actual));
      if (accion === "deshacer") {
        const clave = modoCompra.ultimo;
        modoCompra.ultimo = null;
        modoCompra.i = modoCompra.claves.indexOf(clave);
        return marcarCompra(clave, false);
      }
      if (accion === "anterior") {
        modoCompra.ultimo = null;
        modoCompra.i = Math.max(0, modoCompra.i - 1);
        return pintarModoCompra();
      }
      if (accion === "saltar") {
        modoCompra.ultimo = null;
        modoCompra.i++;
        return pintarModoCompra();
      }
      if (accion === "hecho") {
        modoCompra.ultimo = actual;
        avanzarModoCompra(modoCompra.i + 1);
        return marcarCompra(actual, true);
      }
    });
  });
}

// Al volver de la tienda (la app vuelve a estar visible) se da por añadido.
function initModoCompra() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !modoCompra?.abierto) return;
    const clave = modoCompra.abierto;
    modoCompra.abierto = null;
    if (modoCompra.claves[modoCompra.i] !== clave) return;
    modoCompra.ultimo = clave;
    avanzarModoCompra(modoCompra.i + 1);
    marcarCompra(clave, true);
  });
}

function initMercadona() {
  initModoCompra();
  document.getElementById("merc-cancelar").addEventListener("click", cerrarSelectorMercadona);
  document.getElementById("merc-buscar").addEventListener("input", pintarResultadosMercadona);
  document.getElementById("merc-quitar").addEventListener("click", () => {
    if (entradaMercadona) elegirProductoMercadona(entradaMercadona, null);
  });
}

async function asegurarCatalogoMercadona({ forzar = false } = {}) {
  const wh = leerLocal("fame-mercadona-wh");
  if (!wh || !RECETAS_PROXY_URL) return null;
  if (catalogoMercadona && !forzar && catalogoMercadona.wh === wh) return catalogoMercadona;
  if (cargandoMercadona) return cargandoMercadona;
  errorMercadona = "";
  renderPanelMercadona();
  cargandoMercadona = cargarCatalogo(RECETAS_PROXY_URL, wh, { forzar })
    .then(({ productos, fecha }) => {
      catalogoMercadona = { wh, productos, fecha, porId: new Map(productos.map((p) => [p.id, p])) };
      return catalogoMercadona;
    })
    .catch((e) => {
      errorMercadona = e.message;
      return null;
    })
    .finally(() => {
      cargandoMercadona = null;
      renderListaCompra();
      if (!document.getElementById("mercadona-modal").hidden) pintarResultadosMercadona();
    });
  return cargandoMercadona;
}

function renderPanelMercadona() {
  const panel = document.getElementById("mercadona-panel");
  if (!panel) return;
  panel.hidden = tiendaOnline !== "mercadona";
  if (panel.hidden) return;
  const cp = leerLocal("fame-mercadona-cp");
  const wh = leerLocal("fame-mercadona-wh");
  let estado;
  if (!wh) estado = "Pon tu código postal para ver los productos y precios de tu Mercadona.";
  else if (cargandoMercadona) estado = "Descargando el catálogo de Mercadona…";
  else if (errorMercadona) estado = `No se ha podido cargar el catálogo: ${escapeHTML(errorMercadona)}`;
  else if (catalogoMercadona) {
    const fecha = new Date(catalogoMercadona.fecha).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
    estado = `${catalogoMercadona.productos.length.toLocaleString("es-ES")} productos · precios del ${fecha}`;
  } else estado = "";
  panel.innerHTML = `
    <form class="merc-cp">
      <input type="text" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" placeholder="Código postal" value="${escapeHTML(cp)}" aria-label="Código postal" />
      <button type="submit" class="btn-ghost btn-small">${wh ? "Cambiar" : "Usar"}</button>
      ${wh ? `<button type="button" class="btn-ghost btn-small merc-actualizar" title="Volver a descargar precios">${icono("recargar")} Actualizar</button>` : ""}
    </form>
    <p class="hint">${estado}</p>`;
  panel.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nuevo = panel.querySelector("input").value.trim();
    if (!/^\d{5}$/.test(nuevo)) {
      showToast("El código postal debe tener 5 cifras.", "error");
      return;
    }
    try {
      const almacen = await almacenDeCodigoPostal(RECETAS_PROXY_URL, nuevo);
      guardarLocal("fame-mercadona-cp", nuevo);
      guardarLocal("fame-mercadona-wh", almacen);
      catalogoMercadona = null;
      asegurarCatalogoMercadona();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  panel.querySelector(".merc-actualizar")?.addEventListener("click", () => asegurarCatalogoMercadona({ forzar: true }));
}

// El producto elegido para esa entrada: con los datos del catálogo actual si
// está cargado (precio al día) o, si no, con los que se guardaron al elegirlo.
function productoMercadona(entrada) {
  const guardado = alimentosCache.find((a) => a.id === entrada.alimentoId)?.mercadona;
  if (!guardado) return null;
  return catalogoMercadona?.porId.get(guardado.id) || guardado;
}

function lineaMercadona(entrada, marcado) {
  if (tiendaOnline !== "mercadona" || marcado || entrada.cubierto) return "";
  const p = productoMercadona(entrada);
  if (!p) {
    return `<button type="button" class="merc-elegir" data-merc="${escapeHTML(entrada.clave)}">${icono("buscar")} Elegir producto</button>`;
  }
  const { envases, exacto } = envasesNecesarios(entrada.aComprar, p);
  const foto = urlFoto(p, 96);
  return `
    <button type="button" class="merc-linea" data-merc="${escapeHTML(entrada.clave)}" title="Cambiar de producto">
      ${foto ? `<img src="${foto}" alt="" loading="lazy" />` : ""}
      <span class="merc-texto">
        <span class="merc-nombre">${escapeHTML(p.n)}</span>
        <span class="hint">${escapeHTML(formatoProducto(p))} · ${envases} × ${euros(p.p)}${exacto ? "" : " (revisa la cantidad)"}</span>
      </span>
    </button>`;
}

// Total del pedido: lo que falta por comprar y tiene producto elegido.
function totalMercadona(entradas) {
  let total = 0;
  let conProducto = 0;
  const pendientes = entradas.filter((e) => !e.cubierto);
  for (const e of pendientes) {
    const p = productoMercadona(e);
    if (!p?.p) continue;
    conProducto++;
    total += envasesNecesarios(e.aComprar, p).envases * p.p;
  }
  return { total, conProducto, pendientes: pendientes.length };
}

let entradaMercadona = null;

async function abrirSelectorMercadona(entrada) {
  entradaMercadona = entrada;
  document.getElementById("merc-modal-titulo").textContent = `Producto para «${entrada.nombre}»`;
  const falta = textoFalta(entrada.aComprar);
  document.getElementById("merc-falta").textContent = falta ? `Hace falta: ${falta}` : "";
  document.getElementById("merc-buscar").value = entrada.nombre;
  document.getElementById("merc-quitar").hidden = !productoMercadona(entrada);
  document.getElementById("mercadona-modal").hidden = false;
  pintarResultadosMercadona();
  if (!catalogoMercadona) await asegurarCatalogoMercadona();
}

function cerrarSelectorMercadona() {
  document.getElementById("mercadona-modal").hidden = true;
  entradaMercadona = null;
}

function pintarResultadosMercadona() {
  const cont = document.getElementById("merc-resultados");
  const entrada = entradaMercadona;
  if (!entrada) return;
  if (!catalogoMercadona) {
    cont.innerHTML = `<p class="hint">${cargandoMercadona ? "Descargando el catálogo de Mercadona…" : errorMercadona ? `No se ha podido cargar el catálogo: ${escapeHTML(errorMercadona)}` : "Pon tu código postal en la lista de la compra."}</p>`;
    return;
  }
  const texto = document.getElementById("merc-buscar").value;
  const lista = buscarProductos(catalogoMercadona.productos, texto, entrada.seccion, 12, entrada.aComprar);
  const elegido = productoMercadona(entrada)?.id;
  if (!lista.length) {
    cont.innerHTML = `<p class="hint">No hay productos con ese nombre. Prueba con otra palabra.</p>`;
    return;
  }
  cont.innerHTML = lista
    .map((p) => {
      const { envases, exacto } = envasesNecesarios(entrada.aComprar, p);
      const foto = urlFoto(p, 96);
      return `
      <button type="button" class="merc-opcion ${p.id === elegido ? "elegido" : ""}" data-id="${escapeHTML(p.id)}">
        ${foto ? `<img src="${foto}" alt="" loading="lazy" />` : `<span class="merc-sin-foto"></span>`}
        <span class="merc-texto">
          <span class="merc-nombre">${escapeHTML(p.n)}</span>
          <span class="hint">${escapeHTML(formatoProducto(p))} · ${escapeHTML(precioReferencia(p))}</span>
        </span>
        <span class="merc-precio"><strong>${euros(p.p)}</strong><span class="hint">${exacto ? `× ${envases}` : ""}</span></span>
      </button>`;
    })
    .join("");
  cont.querySelectorAll(".merc-opcion").forEach((btn) => {
    btn.addEventListener("click", () => elegirProductoMercadona(entrada, catalogoMercadona.porId.get(btn.dataset.id)));
  });
}

// Se guarda en el alimento (en Firebase): así toda la familia ve la misma
// elección y la próxima semana ya sale puesto.
async function elegirProductoMercadona(entrada, producto) {
  cerrarSelectorMercadona();
  let alimento = entrada.alimentoId && alimentosCache.find((a) => a.id === entrada.alimentoId);
  if (!alimento) alimento = await resolverAlimento(entrada.nombre);
  if (!alimento) return;
  const guardado = producto
    ? (({ id, n, c, pk, s, u, ap, tu, p, r, rf, img, sl }) => ({ id, n, c, pk, s, u, ap, tu: tu ?? null, p, r, rf, img, sl }))(producto)
    : null;
  alimento.mercadona = guardado;
  guardarAlimento({ id: alimento.id, mercadona: guardado });
  renderListaCompra();
}

function enlaceTienda(entrada, marcado) {
  const tienda = TIENDAS_ONLINE[tiendaOnline];
  if (!tienda || marcado || entrada.cubierto) return "";
  const producto = tiendaOnline === "mercadona" && productoMercadona(entrada);
  if (producto) {
    return `<a class="btn-tienda" href="${urlProducto(producto)}" target="_blank" rel="noopener" title="Abrir «${escapeHTML(producto.n)}» en Mercadona" aria-label="Abrir en Mercadona">${icono("carrito")}</a>`;
  }
  return `<a class="btn-tienda" href="${tienda.buscar(entrada.nombre)}" target="_blank" rel="noopener" title="Buscar «${escapeHTML(entrada.nombre)}» en ${tienda.nombre}" aria-label="Buscar en ${tienda.nombre}">${icono("carrito")}</a>`;
}

function renderListaCompra() {
  const cont = document.getElementById("lista-compra-contenido");
  if (!cont) return;
  renderPanelMercadona();
  if (tiendaOnline === "mercadona" && !catalogoMercadona && !cargandoMercadona && !errorMercadona) asegurarCatalogoMercadona();
  const entradas = agruparCompra(compraUsos, compraDoc.extras, inventarioCache, alimentosCache);
  for (const e of entradas) if (!SECCIONES.some((s) => s.id === e.seccion)) e.seccion = "otros";
  entradasCompra = entradas;
  if (modoCompra) pintarModoCompra();

  if (entradas.length === 0) {
    cont.innerHTML = `<div class="empty-state"><span class="empty-icono">${icono("carrito")}</span><p>No hay nada que comprar: no hay menú esta semana o sus platos no tienen ingredientes.</p></div>`;
    return;
  }

  const hecho = (e) => e.cubierto || !!compraDoc.marcados[e.clave];
  const listos = entradas.filter(hecho).length;
  const porcentaje = Math.round((listos / entradas.length) * 100);
  const opcionesSeccion = SECCIONES.map((s) => `<option value="${s.id}">${s.icono} ${s.nombre}</option>`).join("");
  let html = `
    <p class="compra-resumen"><span><strong>${listos}</strong> de ${entradas.length} listos</span><span>${entradas.length - listos} por comprar</span></p>
    <div class="compra-progreso"><span style="width:${porcentaje}%"></span></div>`;
  if (tiendaOnline === "mercadona") {
    const { total, conProducto, pendientes } = totalMercadona(entradas);
    html += `<p class="merc-total"><span>Total estimado en Mercadona</span><strong>${euros(total)}</strong></p>
      <p class="hint merc-total-nota">${conProducto} de ${pendientes} productos con producto elegido${conProducto < pendientes ? "; elige el resto para completar el total" : ""}.</p>`;
  }
  const porComprar = entradas.length - listos;
  if (TIENDAS_ONLINE[tiendaOnline] && porComprar > 0) {
    html += `<button type="button" id="btn-modo-compra" class="btn-primary mc-empezar">${icono("carrito")} Modo compra en ${TIENDAS_ONLINE[tiendaOnline].nombre} (${porComprar})</button>`;
  }

  html += `<div class="compra-secciones">`;
  for (const seccion of SECCIONES) {
    const items = entradas
      .filter((e) => e.seccion === seccion.id)
      .sort((a, b) => Number(hecho(a)) - Number(hecho(b)) || a.nombre.localeCompare(b.nombre, "es"));
    if (!items.length) continue;
    html += `<section class="compra-seccion"><h3 class="compra-seccion-titulo">${seccion.icono} ${seccion.nombre} <span class="hint">(${items.length})</span></h3><ul class="compra-lista">`;
    for (const e of items) {
      const marcado = !!compraDoc.marcados[e.clave];
      const extras = e.extras
        .map((x) => `<span class="compra-extra">a mano: ${escapeHTML([x.cantidad, x.unidad].filter((v) => v != null && v !== "").join(" ") || "sin cantidad")}<button type="button" class="btn-quitar-plato" data-extra="${x.id}" title="Quitar">×</button></span>`)
        .join("");
      html += `
        <li class="${marcado ? "comprado" : ""} ${e.cubierto ? "cubierto" : ""}" data-clave="${escapeHTML(e.clave)}">
          <input type="checkbox" ${marcado ? "checked" : ""} />
          <div class="compra-item-info">
            <div class="compra-item-nombre">${escapeHTML(e.nombre)}</div>
            <div class="compra-item-nota">${notaEntrada(e)}</div>
            ${e.platos.length ? `<div class="compra-item-platos">para: ${escapeHTML(e.platos.join(", "))}</div>` : ""}
            ${extras}
            ${lineaMercadona(e, marcado)}
          </div>
          ${enlaceTienda(e, marcado)}
          <select class="select-seccion" title="Mover a otra sección">${opcionesSeccion}</select>
        </li>`;
    }
    html += `</ul></section>`;
  }
  html += `</div>`;
  cont.innerHTML = html;

  cont.querySelectorAll("li[data-clave]").forEach((li) => {
    const entrada = entradas.find((e) => e.clave === li.dataset.clave);
    const select = li.querySelector(".select-seccion");
    select.value = entrada.seccion;
    select.addEventListener("change", () => cambiarSeccion(entrada, select.value));
    li.querySelector('input[type="checkbox"]').addEventListener("change", (ev) => {
      compraDoc.marcados[entrada.clave] = ev.target.checked;
      li.classList.toggle("comprado", ev.target.checked);
      guardarListaCompra(compraSemanaId, compraDoc);
      // Breve pausa para que se vea el check antes de que baje al final.
      setTimeout(renderListaCompra, 350);
    });
  });
  document.getElementById("btn-modo-compra")?.addEventListener("click", abrirModoCompra);
  cont.querySelectorAll("[data-merc]").forEach((btn) => {
    btn.addEventListener("click", () => abrirSelectorMercadona(entradas.find((e) => e.clave === btn.dataset.merc)));
  });
  cont.querySelectorAll("[data-extra]").forEach((btn) => {
    btn.addEventListener("click", () => {
      compraDoc.extras = compraDoc.extras.filter((x) => x.id !== btn.dataset.extra);
      guardarListaCompra(compraSemanaId, compraDoc);
      renderListaCompra();
    });
  });
}

// La sección se guarda en el alimento, así la próxima vez ya sale bien.
async function cambiarSeccion(entrada, seccion) {
  let alimento = entrada.alimentoId && alimentosCache.find((a) => a.id === entrada.alimentoId);
  if (!alimento) alimento = await resolverAlimento(entrada.nombre);
  if (!alimento) return;
  alimento.seccion = seccion;
  guardarAlimento({ id: alimento.id, seccion });
  renderListaCompra();
}


// ---------- Importar el menú escolar: PDF (se guardan todas sus semanas) o foto (solo texto) ----------

function initEscolarOCR() {
  if (window.pdfjsLib) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  }

  const btn = document.getElementById("btn-importar-foto");
  const input = document.getElementById("escolar-foto");
  btn.addEventListener("click", () => input.click());

  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    const resultado = document.getElementById("escolar-ocr-resultado");
    try {
      if (file.type === "application/pdf") {
        resultado.hidden = true;
        await importarPDFEscolar(file);
      } else {
        if (!window.Tesseract) {
          showToast("No se pudo cargar el lector de texto.", "error");
          return;
        }
        resultado.hidden = false;
        resultado.textContent = "Leyendo imagen… puede tardar unos segundos.";
        const { data } = await Tesseract.recognize(file, "spa");
        resultado.textContent = data.text.trim() || "No se ha podido leer texto en la imagen.";
        showToast("Foto leída: copia los platos a su día abajo. El volcado automático solo funciona con PDF.", "info");
      }
    } catch (err) {
      resultado.hidden = false;
      resultado.textContent = "No se ha podido leer el archivo: " + (err?.message || err);
    }
    input.value = "";
  });
}

// Guarda el menú del cole de todas las semanas del PDF (cada una en su
// semana), conservando la comida y la cena de casa que ya hubiera.
async function importarPDFEscolar(file) {
  if (!window.pdfjsLib) {
    showToast("No se pudo cargar el lector de PDF.", "error");
    return;
  }
  const paginas = await extraerPaginasPDF(pdfjsLib, await file.arrayBuffer());
  if (paginas.flat().length === 0) {
    showToast("El PDF no tiene texto (parece un escaneo). Prueba a subirlo como foto.", "error");
    return;
  }
  const { semanas } = parsearMenuEscolar(paginas);
  const conFecha = semanas.filter((s) => s.lunes);
  if (semanas.length === 0) {
    showToast("No he reconocido la tabla del menú en este PDF; tendrás que rellenarlo a mano.", "error");
    return;
  }
  if (conFecha.length === 0) {
    showToast("No encuentro el mes y el año en el PDF, así que no sé a qué semanas corresponde. Rellénalo a mano.", "error");
    return;
  }

  const existentes = await Promise.all(conFecha.map((s) => obtenerMenuNormalizado(s.lunes)));
  const yaHabiaCole = existentes.some((m) => DIAS_ESCOLAR.some((d) => normalizarEscolarDia(m?.menuEscolar?.[d]).primero.nombre));
  if (yaHabiaCole) {
    const ok = await confirmDialog("Algunas de estas semanas ya tenían menú del cole. Se sustituirá por el del PDF (la comida y la cena de casa no se tocan). ¿Continuar?");
    if (!ok) return;
  }

  conFecha.forEach((semana, i) => {
    const menuEscolar = {};
    for (const dia of DIAS_ESCOLAR) {
      const d = semana.dias[dia];
      menuEscolar[dia] = d ? { primero: d.primero, segundo: d.segundo, postre: d.postre } : escolarDiaVacio();
    }
    guardarMenu(semana.lunes, { dias: existentes[i]?.dias || diasVacios(), menuEscolar });
  });

  const actual = semanaSeleccionada();
  const destino = conFecha.some((s) => s.lunes === actual) ? actual : conFecha[0].lunes;
  menuActualDias = null;
  cambiarSemana(destino);
  document.getElementById("menu-escolar-box").open = true;

  const primera = conFecha[0].lunes;
  const ultima = conFecha[conFecha.length - 1].lunes;
  const fmt = (iso, n) => parseISO(sumarDias(iso, n)).toLocaleDateString("es-ES", { day: "numeric", month: "long" });
  const sinFecha = semanas.length - conFecha.length;
  showToast(
    `Guardado el menú del cole de ${conFecha.length} semanas (del ${fmt(primera, 0)} al ${fmt(ultima, 4)}). Muévete con ◀ ▶ para revisarlas.` +
      (sinFecha ? ` ${sinFecha} semana(s) sin fecha no se han podido guardar.` : ""),
    "success"
  );
}


// ---------- escáner de código de barras ----------

// ---------- reconocer alimentos con foto (Gemini a través del Worker) ----------

function initFotoAlimentos() {
  const input = document.getElementById("foto-alimento-input");
  document.getElementById("btn-foto-alimento").addEventListener("click", () => {
    if (!RECETAS_PROXY_URL) {
      showToast("Falta configurar el Worker de Cloudflare (js/recetas-config.js).", "error");
      return;
    }
    input.value = "";
    input.click();
  });
  input.addEventListener("change", () => {
    if (input.files?.[0]) reconocerFoto(input.files[0]);
  });
  document.getElementById("foto-cancelar").addEventListener("click", cerrarFotoModal);
  document.getElementById("foto-reintentar").addEventListener("click", () => {
    if (ultimaFotoAlimentos) reconocerFoto(ultimaFotoAlimentos);
  });
  document.getElementById("foto-guardar").addEventListener("click", guardarAlimentosDeFoto);
}

// La última foto enviada, para poder reintentar sin volver a sacarla.
let ultimaFotoAlimentos = null;

function cerrarFotoModal() {
  ultimaFotoAlimentos = null;
  document.getElementById("foto-modal").hidden = true;
  document.getElementById("foto-resultados").innerHTML = "";
}

// Reduce la foto a 800 px de lado mayor en JPEG: basta para reconocer y
// viaja mucho más rápido que la original del móvil (menos espera y menos
// fallos con mala cobertura).
async function fotoEnBase64(archivo, lado = 800) {
  let imagen;
  try {
    imagen = await createImageBitmap(archivo);
  } catch (e) {
    // Formatos que createImageBitmap no abre en algunos móviles: se prueba con <img>.
    imagen = await new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(archivo);
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("no se puede abrir la foto; prueba a sacarla otra vez"));
      img.src = url;
    });
  }
  const ancho = imagen.width || imagen.naturalWidth;
  const alto = imagen.height || imagen.naturalHeight;
  const escala = Math.min(1, lado / Math.max(ancho, alto));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(ancho * escala);
  canvas.height = Math.round(alto * escala);
  canvas.getContext("2d").drawImage(imagen, 0, 0, canvas.width, canvas.height);
  imagen.close?.();
  if (imagen.src) URL.revokeObjectURL(imagen.src);
  return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
}

// Mensaje entendible para los fallos de red o de tiempo.
function motivoFalloFoto(e) {
  if (e.name === "AbortError" || e.name === "TimeoutError") return "ha tardado demasiado. Inténtalo de nuevo en un momento.";
  if (e instanceof TypeError) return "no hay conexión con el servidor. Comprueba la conexión a internet.";
  return e.message;
}

async function reconocerFoto(archivo) {
  const estado = document.getElementById("foto-estado");
  const resultados = document.getElementById("foto-resultados");
  const guardar = document.getElementById("foto-guardar");
  const reintentar = document.getElementById("foto-reintentar");
  ultimaFotoAlimentos = archivo;
  resultados.innerHTML = "";
  guardar.disabled = true;
  reintentar.hidden = true;
  document.getElementById("foto-ubicacion-fila").hidden = true;
  document.getElementById("foto-modal").hidden = false;
  // Contador de segundos: con Gemini saturado la espera puede alargarse.
  const inicio = Date.now();
  const pintarEspera = () => {
    const s = Math.round((Date.now() - inicio) / 1000);
    estado.textContent = s < 3 ? "Reconociendo alimentos…" : `Reconociendo alimentos… ${s} s`;
  };
  pintarEspera();
  const reloj = setInterval(pintarEspera, 1000);

  let alimentos;
  try {
    const imagen = await fotoEnBase64(archivo);
    const res = await fetch(new URL("reconocer", RECETAS_PROXY_URL), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imagen, conocidos: alimentosCache.map((a) => a.nombre) }),
      signal: AbortSignal.timeout(60_000),
    });
    const datos = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(datos.error || `error ${res.status}`);
    alimentos = datos.alimentos || [];
  } catch (e) {
    estado.textContent = `No se ha podido reconocer la foto: ${motivoFalloFoto(e)}`;
    reintentar.hidden = false;
    return;
  } finally {
    clearInterval(reloj);
  }
  // Se ha cancelado mientras esperaba (Cancelar cierra la ventana).
  if (ultimaFotoAlimentos !== archivo) return;

  if (!alimentos.length) {
    estado.textContent = "No he encontrado alimentos en la foto. Prueba con más luz, más cerca y con los alimentos separados.";
    reintentar.hidden = false;
    return;
  }
  estado.textContent = "Revisa lo reconocido: corrige lo que haga falta y desmarca lo que no quieras añadir.";
  resultados.innerHTML = alimentos
    .map(
      (a) => `
      <div class="foto-fila">
        <input type="checkbox" checked aria-label="Añadir" />
        <input type="text" class="foto-nombre" list="alimentos-conocidos" value="${escapeHTML(a.nombre)}" />
        <input type="number" class="foto-cantidad" min="0" step="0.1" placeholder="Cant." value="${a.cantidad ?? ""}" />
        <input type="text" class="foto-unidad" placeholder="ud" value="${escapeHTML(a.unidad || "")}" />
      </div>`
    )
    .join("");
  document.getElementById("foto-ubicacion-fila").hidden = false;
  guardar.disabled = false;
}

async function guardarAlimentosDeFoto() {
  const filas = [...document.querySelectorAll("#foto-resultados .foto-fila")]
    .filter((f) => f.querySelector('input[type="checkbox"]').checked)
    .map((f) => ({
      nombre: f.querySelector(".foto-nombre").value.trim(),
      cantidad: f.querySelector(".foto-cantidad").value ? Number(f.querySelector(".foto-cantidad").value) : null,
      unidad: f.querySelector(".foto-unidad").value.trim(),
    }))
    .filter((f) => f.nombre);
  const ubicacion = document.getElementById("foto-ubicacion").value;
  cerrarFotoModal();
  if (!filas.length) return;

  const nombres = [];
  for (const fila of filas) {
    const alimento = await resolverAlimento(fila.nombre);
    if (!alimento) continue;
    // Si ya hay ese alimento en el mismo sitio y con la misma unidad, suma la cantidad.
    const existente = inventarioCache.find(
      (i) => i.alimentoId === alimento.id && i.ubicacion === ubicacion && (i.unidad || "") === fila.unidad
    );
    const item = existente
      ? {
          ...existente,
          cantidad: fila.cantidad == null ? existente.cantidad : (existente.cantidad || 0) + fila.cantidad,
          actualizado: toISO(new Date()),
        }
      : {
          id: null,
          alimentoId: alimento.id,
          nombre: alimento.nombre,
          cantidad: fila.cantidad,
          unidad: fila.unidad,
          ubicacion,
          detalle: "",
          codigoBarras: null,
          actualizado: toISO(new Date()),
        };
    await guardarItemInventario(item);
    nombres.push(alimento.nombre);
  }
  inventarioCache = await listarInventario();
  renderInventarioList();
  buildAlimentosConocidos();
  if (nombres.length) {
    cerrarPanel("panel-inventario");
    showToast(`Añadido a la despensa: ${nombres.join(", ")}.`, "success");
  }
}

function initBarcodeScanner() {
  document.getElementById("btn-escanear").addEventListener("click", abrirEscaner);
  document.getElementById("barcode-cancelar").addEventListener("click", cerrarEscaner);
}

async function abrirEscaner() {
  if (!window.Html5Qrcode) {
    showToast("No se pudo cargar el lector de códigos de barras.", "error");
    return;
  }
  document.getElementById("barcode-modal").hidden = false;
  const F = window.Html5QrcodeSupportedFormats;
  html5QrScanner = new Html5Qrcode("barcode-reader", {
    formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128],
    experimentalFeatures: { useBarCodeDetectorIfSupported: true },
    verbose: false,
  });
  try {
    await html5QrScanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: (ancho, alto) => ({ width: Math.floor(ancho * 0.85), height: Math.floor(Math.min(alto, ancho) * 0.45) }) },
      onBarcodeDetected,
      () => {}
    );
  } catch (err) {
    const motivo = String(err?.message || err);
    const texto = /NotAllowed|Permission/i.test(motivo)
      ? "No hay permiso para usar la cámara. Actívalo en los ajustes del sitio (candado junto a la dirección) y vuelve a intentarlo."
      : "No se pudo abrir la cámara: " + motivo;
    showToast(texto, "error");
    await cerrarEscaner();
  }
}

async function onBarcodeDetected(decodedText) {
  await cerrarEscaner();
  document.getElementById("inv-codigo").value = decodedText;
  showToast("Código detectado: " + decodedText, "success");
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${decodedText}.json`);
    const data = await res.json();
    if (data.status === 1 && data.product?.product_name) {
      document.getElementById("inv-nombre").value = data.product.product_name;
    } else {
      showToast("Producto no encontrado en Open Food Facts, escribe el nombre a mano.", "info");
    }
  } catch (e) {
    // Sin conexión con el servicio externo: seguimos, el código ya quedó guardado.
  }
}

async function cerrarEscaner() {
  document.getElementById("barcode-modal").hidden = true;
  if (html5QrScanner) {
    try {
      await html5QrScanner.stop();
      html5QrScanner.clear();
    } catch (e) {
      // el escáner ya estaba parado
    }
    html5QrScanner = null;
  }
}

// ---------- importar recetas (web o texto pegado) ----------

function initImportarReceta() {
  document.getElementById("btn-importar-url").addEventListener("click", () => importarRecetaURL(document.getElementById("importar-url").value));
  document.getElementById("importar-url").addEventListener("keydown", (e) => {
    if (e.key === "Enter") importarRecetaURL(e.target.value);
  });
  document.getElementById("btn-importar-texto").addEventListener("click", () => {
    const plato = desdeTexto(document.getElementById("importar-texto").value);
    if (!plato || !plato.nombre) {
      showToast("No he encontrado una receta en ese texto.", "error");
      return;
    }
    rellenarFormularioConReceta(plato);
    document.getElementById("importar-texto").value = "";
  });
}

async function importarRecetaURL(texto) {
  const url = (String(texto).match(/https?:\/\/\S+/) || [])[0];
  if (!url) {
    showToast("Pega el enlace completo de la receta (empieza por https://).", "error");
    return;
  }
  if (!RECETAS_PROXY_URL) {
    showToast("Falta configurar el intermediario de recetas (README → «Importar recetas de webs»). Mientras, usa «Pegar texto».", "error");
    return;
  }
  const btn = document.getElementById("btn-importar-url");
  btn.disabled = true;
  btn.textContent = "Importando…";
  try {
    const res = await fetch(`${RECETAS_PROXY_URL}?url=${encodeURIComponent(url)}`);
    const datos = await res.json().catch(() => ({}));
    if (!res.ok || !datos.receta) throw new Error(datos.error || `error ${res.status}`);
    rellenarFormularioConReceta(desdeSchemaOrg(datos.receta, datos.url || url));
    document.getElementById("importar-url").value = "";
  } catch (err) {
    showToast("No se ha podido importar: " + (err?.message || err), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Importar";
  }
}

// Rellena el formulario de plato nuevo con la receta importada; se revisa y
// se guarda como cualquier otro (los ingredientes pasan por el catálogo de
// alimentos al guardar).
function rellenarFormularioConReceta(plato) {
  resetFormPlato();
  document.getElementById("plato-nombre").value = plato.nombre;
  document.getElementById("plato-categoria").value = plato.categoria;
  document.getElementById("plato-curso").value = plato.curso;
  document.getElementById("plato-tiempo").value = plato.tiempoPrep;
  document.getElementById("plato-fuente").value = plato.fuente || "";
  if (plato.fotoUrl) mostrarFotoFormulario({ fotoUrl: plato.fotoUrl });
  resetIngredientes(plato.ingredientes);
  resetPasos(plato.pasos);
  document.getElementById("btn-cancelar-edicion").hidden = false;
  document.getElementById("importar-receta").open = false;
  abrirPanel("panel-plato");
  showToast(`Receta cargada: ${plato.ingredientes.length} ingredientes y ${plato.pasos.length} pasos. Revísala y pulsa «Guardar receta».`, "success");
}

// Al compartir una página con Fame desde el móvil (Compartir → Fame), la app
// se abre con el enlace en la dirección; se importa en cuanto hay sesión.
function recetaCompartida() {
  const params = new URLSearchParams(location.search);
  const texto = [params.get("url"), params.get("text"), params.get("title")].filter(Boolean).join(" ");
  const url = (texto.match(/https?:\/\/\S+/) || [])[0];
  if (!url) return;
  history.replaceState(null, "", location.pathname);
  document.querySelector('[data-tab="platos"]').click();
  importarRecetaURL(url);
}

// ---------- PWA: service worker e instalación ----------

function initPWA() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("Service worker no registrado:", err));
  }

  // Chrome/Edge/Android avisan de que la app se puede instalar; en iPhone no
  // existe este evento y se instala con Compartir → Añadir a pantalla de inicio.
  const btn = document.getElementById("btn-instalar");
  let aviso = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    aviso = e;
    btn.hidden = false;
  });
  btn.addEventListener("click", async () => {
    if (!aviso) return;
    aviso.prompt();
    await aviso.userChoice;
    aviso = null;
    btn.hidden = true;
  });
  window.addEventListener("appinstalled", () => (btn.hidden = true));
}

// ---------- arranque ----------

document.addEventListener("DOMContentLoaded", () => {
  initTabs();
  buildDiasEspecialesTabla();
  buildMenuEscolarGrid();
  initMenuEscolarPersistence();
  buildFiltroCategoriaChips();
  initNavegadorSemanas();
  initDeslizarDias();
  initDeslizarPantallas();
  initCompartir();
  initLector();
  initPantallaEncendida();
  initPaneles();
  initReceta();
  initTiendaOnline();
  initFormPlato();
  initFormConfig();
  initGenerarMenu();
  initImprimir();
  initFormInventario();
  initBarcodeScanner();
  initFotoAlimentos();
  initCompra();
  initEscolarOCR();
  initPWA();
  initImportarReceta();
  window.addEventListener("fame:error-guardado", (e) => {
    console.error(e.detail);
    showToast("No se ha podido guardar un cambio en el servidor: " + (e.detail?.message || e.detail), "error");
  });
  initAuth();
});

// Utilidad de un solo uso: pega en la consola del navegador (con sesión
// iniciada) `importarSeed()` para cargar el catálogo de ejemplo de
// data/platos-seed.json. Ver README.
window.importarSeed = async function importarSeed() {
  const res = await fetch("data/platos-seed.json");
  const platos = await res.json();
  for (const plato of platos) await guardarPlato(plato);
  platosCache = await listarPlatos();
  renderPlatosList();
  console.log(`Importados ${platos.length} platos.`);
};

// ---------- Tema claro / oscuro ----------
function temaActual() {
  const forzado = document.documentElement.dataset.theme;
  if (forzado) return forzado;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function pintarBotonTema() {
  const oscuro = temaActual() === "dark";
  document.documentElement.classList.toggle("tema-oscuro", oscuro);
  const btn = document.getElementById("btn-tema");
  if (btn) btn.title = oscuro ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
}

function initTema() {
  pintarBotonTema();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", pintarBotonTema);
  document.getElementById("btn-tema")?.addEventListener("click", () => {
    const nuevo = temaActual() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nuevo;
    try { localStorage.setItem("fame-tema", nuevo); } catch (e) {}
    pintarBotonTema();
  });
}

initTema();
