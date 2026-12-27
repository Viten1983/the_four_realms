// ============================================================
// PLATEAU 3D — The Four Realms
// Même contrat que le plateau 2D (index.html) : mêmes données reçues de
// Python, même événement « cell_click » renvoyé. Seul l'affichage change.
// ============================================================
import * as THREE from "three";
import { OrbitControls } from "three/addons/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const SQRT3 = Math.sqrt(3);
// Image du plateau, calée sur la grille (voir BACKGROUND dans index.html).
// Repère du sol (celui de l'ancienne image du plateau, gardé pour les UV).
const BG = { width: 4096, height: 3072, radius: 104, a1x: 155.5, a1y: 89.5 };
const TILE_R = 0.965;            // rayon d'une case (un petit joint entre les cases)
// Plateau plat : toutes les cases au même niveau (pas d'étages) ; le relief
// vient des montagnes modelées par-dessus et des arbres.
const BOARD_Y = 0.2;
const HEIGHTS = { sea: BOARD_Y, plain: BOARD_Y, forest: BOARD_Y, mountain: BOARD_Y, gold: BOARD_Y, mana: BOARD_Y };
const TERRAIN_COLORS = {
  plain: ["#9dbd62", "#5b6e3c"], forest: ["#3f7a3a", "#1f4220"], mountain: ["#9a8f7c", "#4f483f"],
  sea: ["#3d95c6", "#1b5a82"], gold: ["#d6a94e", "#8a5a00"], mana: ["#5e3a2e", "#3a211b"],
};
const TERRAIN_NAMES = { plain: "Prairie", forest: "Forêt", mountain: "Montagne", sea: "Mer", gold: "Mine d'or", mana: "Volcan de mana" };
const OWNER_INK = { 0: "#15803d", 1: "#1d4ed8", 2: "#b91c1c", 3: "#57534e" };
const FX_ICONS = {
  melee: "⚔️", arrow: "🏹", rock: "🪨", fireball: "☄️", fire: "🔥", acid: "🧪", arcane: "✨",
  ice: "❄️", dark: "🌑", buff: "💪", summon: "🌀", mutation: "🧬", explosion: "💥", loot: "💰",
  move: "🚶", impact: "💢",
};
const FX_COLORS = {
  melee: "#dc2626", arrow: "#b91c1c", rock: "#57534e", fireball: "#ea580c", fire: "#f97316",
  acid: "#65a30d", arcane: "#a855f7", ice: "#38bdf8", dark: "#6d28d9", buff: "#eab308",
  summon: "#c026d3", mutation: "#16a34a", explosion: "#f59e0b", loot: "#ca8a04", impact: "#dc2626",
};
const FONT = "ui-sans-serif, system-ui, 'Segoe UI', sans-serif";
const STEP_MS = 330;
const UNLOCK_AFTER_MS = 2500;
const DEATH_LABEL_MS = 10000;

let shared = null;   // PIECE_IMAGES, FACTION_COLORS, shortName, send()
let host, stage, info, overlay, toolbar;
let renderer, scene, camera, controls, raycaster;
let boardGroup, propsGroup, hlLayer, pieceLayer, marksLayer, fxLayer, hoverRing;
let boardSignature = null;
let boardTexture = null;
let tiles = [];                     // maillages cliquables
const tileTop = new Map();          // "q,r" -> hauteur du dessus de la case
const topMaterials = [];            // dessus des cases (texture posée quand elle est chargée)
let args = null;
let running = false;
let renderedRevision = null;
let locked = false, lockedAt = 0, unlockTimer = null;
let showProps = true;
try { showProps = sessionStorage.getItem("lw3d_props") !== "0"; } catch (e) { /* ignoré */ }
const pieceObjs = new Map();        // id -> groupe 3D
const pulsing = [];                 // matériaux qui pulsent (cibles)
const tweens = [];
let boardCenter = new THREE.Vector3(18, 0, 14.3);

// ------------------------------------------------------------
// OUTILS
// ------------------------------------------------------------
function keyOf(q, r) { return `${q},${r}`; }
function boardRow(q, r) { return r + Math.floor(q / 2); }
function columnName(q) {
  let value = q + 1, result = "";
  while (value > 0) { value -= 1; result = String.fromCharCode(65 + (value % 26)) + result; value = Math.floor(value / 26); }
  return result;
}
function coord(q, r) { return `${columnName(q)}${boardRow(q, r) + 1}`; }
function cellXZ(q, r) { return { x: 1.5 * q, z: SQRT3 * (r + q / 2) }; }
function topAt(q, r) { const t = tileTop.get(keyOf(q, r)); return t === undefined ? HEIGHTS.plain : t; }
function world(pos, lift = 0) { const c = cellXZ(pos[0], pos[1]); return new THREE.Vector3(c.x, topAt(pos[0], pos[1]) + lift, c.z); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function easeInOut(f) { return f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2; }
function rand(q, r, i) {
  let h = (Math.imul(q + 97, 374761393) ^ Math.imul(r + 131, 668265263) ^ Math.imul(i + 7, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function loadJSON(name, fallback) { try { return JSON.parse(sessionStorage.getItem(name) || "null") || fallback; } catch (e) { return fallback; } }
function saveJSON(name, value) { try { sessionStorage.setItem(name, JSON.stringify(value)); } catch (e) { /* ignoré */ } }
function factionColors(piece) {
  const F = shared.FACTION_COLORS;
  return F[piece.faction] || F[piece.owner === 0 ? 0 : 1] || F[0];
}
function pfNumber(value) { return String(Math.round(value * 10) / 10).replace(".", ","); }
function pfColor(faction) { return (shared.FACTION_COLORS[faction] || { fill: "#57534e" }).fill; }
function pfOutline(color) { return color === shared.FACTION_COLORS[3].fill ? "#1c1917" : "#ffffff"; }

// Animations : avancées à chaque image.
function tween(duration, step, done) {
  tweens.push({ start: performance.now(), duration: Math.max(1, duration), step, done });
}
function later(ms, fn) { tween(ms, () => {}, fn); }
function runTweens(now) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    const t = Math.min(1, (now - tw.start) / tw.duration);
    try { tw.step(t); } catch (e) { console.error(e); }
    if (t >= 1) {
      tweens.splice(i, 1);
      if (tw.done) { try { tw.done(); } catch (e) { console.error(e); } }
    }
  }
}

// Libère géométries, matériaux et textures non partagés.
const SHARED_GEOS = new Set();
function shareGeo(geo) { SHARED_GEOS.add(geo); return geo; }
const HIT_MAT = new THREE.MeshBasicMaterial({ visible: false });
HIT_MAT.userData.shared = true;
function disposeObject(obj) {
  obj.traverse(node => {
    if (node.geometry && !SHARED_GEOS.has(node.geometry)) node.geometry.dispose();
    const mats = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    mats.forEach(m => {
      if (m.userData && m.userData.shared) return;
      if (m.map && !(m.map.userData && m.map.userData.cached)) m.map.dispose();
      m.dispose();
    });
  });
}
function clearGroup(group) {
  for (const child of [...group.children]) { group.remove(child); disposeObject(child); }
}

// ------------------------------------------------------------
// MODÈLES 3D DES UNITÉS ET BÂTIMENTS (fichiers .glb), par faction
// Une pièce qui a un modèle est dessinée en figurine sur un socle aux
// couleurs de la faction ; sans modèle (ou si le fichier manque), elle
// garde son médaillon (unité) ou son bloc illustré (bâtiment).
// height : hauteur de la figurine ; footprint : largeur maximale au sol
// (une case fait ~1,9 de large).
// ------------------------------------------------------------
const MODEL_HEIGHT = 1.05;       // hauteur de référence d'une unité
const PEDESTAL_SCALE = 0.5;      // socle des figurines : moitié du socle des médaillons
const DEFERLANTS = 0;
const EXILES = 1;
const DERNIERS_NES = 2;
const VAGABONDS = 3;
const unitSpec = (file, height = MODEL_HEIGHT, footprint = 0.9) => ({ path: `assets/units/${file}.glb`, height, footprint });
const buildingSpec = (file, height = 1.2, footprint = 1.5) => ({ path: `assets/units/${file}.glb`, height, footprint });
// Deux modèles réunis sur un même socle (chargés séparément, assemblés ensuite).
const pairSpec = (a, b, height, footprint) => ({ path: `pair:${a.path}+${b.path}`, parts: [a, b], height, footprint, pedestal: 0.9 });
const MODELS = {
  [DEFERLANTS]: {
    "Déferlant": unitSpec("d_deferlant"),
    "Aspergeur": unitSpec("d_aspergeur", 0.95, 0.9),
    "Rampant": unitSpec("d_rampant", 0.8, 1.05),
    "Costaud": unitSpec("d_costaud", 1.15, 1.1),
    "Kamikaze": unitSpec("d_kamikaze", 0.95, 0.9),
    "Molosse": unitSpec("d_molosse", 1.1, 1.2),
    "Volant": unitSpec("d_volant", 1.15, 1.3),
    "Décimant": unitSpec("d_decimant", 1.2, 1.2),
    "Enragé": unitSpec("d_enrage", 1.05, 1.0),
    "Incubateur": buildingSpec("d_incubateur", 1.25, 1.55),
    "Mare": buildingSpec("d_mare", 1.0, 1.6),
    "Bassin de mutation": buildingSpec("d_bassin_mutation", 1.1, 1.6),
    "Grotte à molosse": buildingSpec("d_grotte_molosse"),
    "Galerie d'enragés": buildingSpec("d_galerie_enrages"),
    "Marais d'aspergeurs": buildingSpec("d_marais_aspergeurs", 1.1, 1.6),
    "Nid": buildingSpec("d_nid"),
  },
  [EXILES]: {
    "Habitations": buildingSpec("e_habitations", 1.2, 1.55),
    "Marché": buildingSpec("e_marche"),
    "Tigre des forêts": unitSpec("e_tigre", 0.95, 1.25),
    "Gobelin": unitSpec("e_gobelin", 0.8, 0.85),
    "Réveil des morts": unitSpec("e_reveil", 1.0, 1.1),
    "Mage des montagnes": unitSpec("e_mage", 1.05, 0.9),
    "Aramil": unitSpec("e_aramil", 1.15, 1.0),
    "Elfe": unitSpec("e_elfe", 1.05, 0.9),
    "Dragon": unitSpec("e_dragon", 1.3, 1.45),
    "Nain des montagnes": unitSpec("e_nain", 0.85, 0.9),
    "Golem de pierre": unitSpec("e_golem", 1.2, 1.15),
    "Mammouth dompté": unitSpec("e_mammouth", 1.25, 1.4),
    "Titan Aragnak": unitSpec("e_titan_aragnak", 1.45, 1.45),
    // Une seule pièce, deux héros : les deux figurines côte à côte.
    "Daeron et Finwe": pairSpec(unitSpec("e_daeron"), unitSpec("e_finwe"), 1.1, 1.0),
    "Daeron": unitSpec("e_daeron"),
    "Finwe": unitSpec("e_finwe"),
    "Petite grotte": buildingSpec("e_petite_grotte"),
    "Forêt enchantée": buildingSpec("e_foret_enchantee", 1.25, 1.55),
    "Terre des Exilés": buildingSpec("e_terre_exiles"),
    "Grande grotte": buildingSpec("e_grande_grotte", 1.25, 1.55),
    "Repère elfique": buildingSpec("e_repere_elfique", 1.25, 1.55),
  },
  [VAGABONDS]: {
    // Héros (pièces « base » : grand socle et fanion, figurine dessus).
    "De Marbourg": unitSpec("v_de_marbourg", 1.15, 1.2),
    "Sayn": unitSpec("v_sayn", 1.1, 1.2),
    "Wulfoad": unitSpec("v_wulfoad", 1.15, 1.2),
    "Campbell": unitSpec("v_campbell", 1.15, 1.2),
    "Aalongue": unitSpec("v_aalongue", 1.15, 1.2),
    // Unités. Les « Super » reprennent le modèle, en plus grand et cerné de jaune.
    "Errant": unitSpec("v_errant"),
    "Super Errant": unitSpec("v_errant", 1.25, 1.1),
    "Ravageur": unitSpec("v_ravageur", 1.05, 1.0),
    "Super Ravageur": unitSpec("v_ravageur", 1.25, 1.15),
    "Sorcier": unitSpec("v_sorcier"),
    "Agile": unitSpec("v_agile"),
    "Barbare": unitSpec("v_barbare", 1.1, 1.0),
    "Voyant": unitSpec("v_voyant"),
    "Silencieux": unitSpec("v_silencieux"),
    "Destruction": unitSpec("v_destruction", 1.2, 1.2),
    "Parfait": unitSpec("v_parfait", 1.15, 1.1),
  },
  [DERNIERS_NES]: {
    "Ouvrier": unitSpec("dn_ouvrier", 0.85, 0.8),
    "Guerrier": unitSpec("dn_guerrier"),
    "Éclaireur": unitSpec("dn_eclaireur", 1.0, 1.0),
    "Archer": unitSpec("dn_archer"),
    "Chevalier": unitSpec("dn_chevalier", 1.15, 1.1),
    "Roi Théobald": unitSpec("dn_roi_theobald", 1.2, 1.1),
    "Catapulte": unitSpec("dn_catapulte", 0.95, 1.2),
    "Catapulte de l'enfer": unitSpec("dn_catapulte_enfer", 1.0, 1.25),
    "Dirigeable": unitSpec("dn_dirigeable", 1.2, 1.4),
    "Griffon": unitSpec("dn_griffon", 1.15, 1.25),
    // La base grandit avec son niveau : Colonie, Ville, Forteresse.
    "Colonie": buildingSpec("dn_colonie", 1.1, 1.45),
    "Ville": buildingSpec("dn_colonie", 1.3, 1.6),
    "Forteresse": buildingSpec("dn_colonie", 1.5, 1.75),
    // Enclos ouvert : un sol de sable sous les murs (sinon on voit le socle rouge).
    "Caserne": { ...buildingSpec("dn_caserne"), floor: "#b0905f" },
    "Forge": buildingSpec("dn_forge"),
    "Écurie": buildingSpec("dn_ecurie"),
    "Archerie": buildingSpec("dn_archerie"),
    "Atelier de siège": buildingSpec("dn_atelier_siege"),
    "Réserve naturelle": buildingSpec("dn_reserve_naturelle"),
  },
};
function modelSpec(p) {
  const table = MODELS[p.faction];
  return (table && table[p.name]) || null;
}
// Chargement anticipé des modèles des factions présentes sur le plateau :
// une pièce qui vient d'être construite apparaît directement en figurine.
function preloadModels(a) {
  const factions = new Set((a.entities || []).map(e => e.faction));
  factions.forEach(f => Object.values(MODELS[f] || {}).forEach(loadModel));
}
const modelCache = new Map();    // fichier -> { state, template, width }
let gltfLoader = null;
// Reflets d'un « studio » neutre, pour les figurines seulement : sans eux,
// les matériaux métalliques des modèles paraissent noirs.
let modelEnv = null;
function modelEnvironment() {
  if (!modelEnv && renderer) {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      modelEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    } catch (e) { console.warn(e); modelEnv = null; }
  }
  return modelEnv;
}
// Modèle chargé une fois par fichier, ramené à une hauteur de 1, centré et
// posé au sol ; chaque pièce l'agrandit ensuite selon sa fiche (modelScale).
function loadPair(spec) {
  let entry = modelCache.get(spec.path);
  if (entry && entry.state !== "loading") return entry.state === "ok" ? entry.template : null;
  if (!entry) { entry = { state: "loading", template: null, width: 1, sx: 1, sz: 1 }; modelCache.set(spec.path, entry); }
  const parts = spec.parts.map(loadModel);
  const states = spec.parts.map(s => modelCache.get(s.path).state);
  if (states.includes("failed")) { entry.state = "failed"; return null; }
  if (parts.includes(null)) return null;
  // Côte à côte sur l'axe x, un peu en quinconce, chacun de hauteur 1.
  const wrap = new THREE.Group();
  const widths = spec.parts.map(s => modelCache.get(s.path).sx);
  const gap = -0.12;   // épaule contre épaule, sur le petit socle
  let x = -(widths[0] + widths[1] + gap) / 2;
  parts.forEach((tpl, i) => {
    const c = tpl.clone(true);
    c.position.set(x + widths[i] / 2, 0, i ? -0.12 : 0.12);
    x += widths[i] + gap;
    wrap.add(c);
  });
  const size = new THREE.Box3().setFromObject(wrap).getSize(new THREE.Vector3());
  entry.sx = size.x; entry.sz = size.z; entry.width = Math.max(size.x, size.z);
  entry.template = wrap;
  entry.state = "ok";
  return wrap;
}
function loadModel(spec) {
  if (spec.parts) return loadPair(spec);
  const path = spec.path;
  let entry = modelCache.get(path);
  if (!entry) {
    entry = { state: "loading", template: null, width: 1, sx: 1, sz: 1 };
    modelCache.set(path, entry);
    gltfLoader = gltfLoader || new GLTFLoader();
    gltfLoader.load(path, gltf => {
      const root = gltf.scene;
      // Taille et position normalisées : même hauteur pour toutes les
      // figurines, centrées sur la case, posées sur le socle.
      root.updateMatrixWorld(true);
      const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
      const scale = 1 / Math.max(size.y, 1e-6);
      root.scale.multiplyScalar(scale);
      entry.width = Math.max(size.x, size.z) * scale;
      entry.sx = size.x * scale;
      entry.sz = size.z * scale;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const center = box.getCenter(new THREE.Vector3());
      root.position.x -= center.x; root.position.z -= center.z; root.position.y -= box.min.y;
      root.traverse(node => {
        if (!node.isMesh) return;
        node.castShadow = true; node.receiveShadow = true;
        node.raycast = () => {};            // clic : c'est le socle qui compte (plus rapide)
        SHARED_GEOS.add(node.geometry);
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach(m => {
          const env = modelEnvironment();
          if (env && m.isMeshStandardMaterial) {
            m.envMap = env;
            m.envMapIntensity = 0.9;
          } else if (m.metalness !== undefined && m.metalness > 0.4) {
            // Sans reflets d'environnement, un métal très « métallique » paraît noir.
            m.metalness = 0.35;
          }
          if (m.map) {
            m.map.userData.cached = true;
            m.map.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
          }
        });
      });
      const wrap = new THREE.Group();
      wrap.add(root);
      entry.template = wrap;
      entry.state = "ok";
      if (args && running) { buildPieces(); invalidate(); }
    }, undefined, error => {
      console.warn(`Modèle 3D introuvable ou illisible : ${path}`, error);
      entry.state = "failed";
      if (args && running) { buildPieces(); invalidate(); }
    });
  }
  return entry.state === "ok" ? entry.template : null;
}
function modelPending(spec) {
  const entry = modelCache.get(spec.path);
  return !!entry && entry.state === "loading";
}
// Agrandissement d'une figurine : la hauteur voulue, sans dépasser la
// largeur permise au sol.
function modelScale(spec) {
  const entry = modelCache.get(spec.path);
  const width = entry ? entry.width : 1;
  return Math.min(spec.height, spec.footprint / Math.max(width, 1e-6));
}
// Sol d'un bâtiment ouvert (enclos de la Caserne) : sable grainé, aux
// dimensions du modèle, juste sous ses murs.
const floorTextures = new Map();
function sandTexture(color) {
  if (!floorTextures.has(color)) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 128, 128);
    const base = new THREE.Color(color);
    for (let i = 0; i < 2600; i++) {
      const shade = base.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.12);
      ctx.fillStyle = `#${shade.getHexString()}`;
      ctx.fillRect(Math.random() * 128, Math.random() * 128, 1.5, 1.5);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.userData.cached = true;
    floorTextures.set(color, tex);
  }
  return floorTextures.get(color);
}
function modelFloor(spec, scale) {
  const entry = modelCache.get(spec.path);
  if (!spec.floor || !entry || entry.state !== "ok") return null;
  const geo = new THREE.BoxGeometry(entry.sx * scale * 0.94, 0.01, entry.sz * scale * 0.94);
  const mat = new THREE.MeshStandardMaterial({ map: sandTexture(spec.floor), roughness: 1, metalness: 0 });
  const floor = new THREE.Mesh(geo, mat);
  floor.receiveShadow = true;
  floor.raycast = () => {};
  return floor;
}

// Contour jaune des unités « Super » : une copie de la figurine gonflée le
// long de ses normales (en coordonnées monde), dessinée après elle et
// seulement là où la figurine n'est pas (stencil) : il ne reste que la
// silhouette jaune autour du modèle.
const SUPER_OUTLINE = new THREE.MeshBasicMaterial({
  color: "#facc15", side: THREE.DoubleSide,
  stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc,
  stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
});
SUPER_OUTLINE.userData.shared = true;
SUPER_OUTLINE.onBeforeCompile = sh => {
  sh.vertexShader = sh.vertexShader.replace("#include <project_vertex>", `
    vec4 lwWorld = modelMatrix * vec4(transformed, 1.0);
    lwWorld.xyz += normalize(mat3(modelMatrix) * normal) * 0.02;
    vec4 mvPosition = viewMatrix * lwWorld;
    gl_Position = projectionMatrix * mvPosition;`);
};
SUPER_OUTLINE.customProgramCacheKey = () => "lw-super-outline";
function isSuper(p) { return typeof p.name === "string" && p.name.startsWith("Super "); }
function superOutline(template) {
  const hull = template.clone(true);
  hull.traverse(node => {
    if (!node.isMesh) return;
    node.material = SUPER_OUTLINE;
    node.castShadow = false; node.receiveShadow = false;
    node.renderOrder = 1;   // après la figurine, qui a marqué le stencil
  });
  return hull;
}

// Copie d'une figurine : géométrie et texture partagées, matériaux propres
// (pour griser, rendre transparent ou faire disparaître une seule pièce).
function figurine(template, p) {
  const fig = template.clone(true);
  fig.traverse(node => {
    if (!node.isMesh) return;
    const one = m => {
      const c = m.clone();
      c.userData = {};
      if (p.dimmed) c.color = new THREE.Color("#9ca3af");
      if (p.invisible) { c.transparent = true; c.opacity = 0.6; }
      if (isSuper(p)) {
        // La figurine marque le stencil : le contour jaune ne la couvre pas.
        c.stencilWrite = true; c.stencilRef = 1;
        c.stencilFunc = THREE.AlwaysStencilFunc; c.stencilZPass = THREE.ReplaceStencilOp;
      }
      return c;
    };
    node.material = Array.isArray(node.material) ? node.material.map(one) : one(node.material);
  });
  return fig;
}

// ------------------------------------------------------------
// IMAGES ET TEXTURES DES PIÈCES (dessinées sur canvas, comme en 2D)
// ------------------------------------------------------------
const imageCache = new Map();   // chemin -> { img, ok, waiters }
function getImage(path, onReady) {
  let entry = imageCache.get(path);
  if (!entry) {
    entry = { img: new Image(), ok: false, failed: false, waiters: [] };
    imageCache.set(path, entry);
    entry.img.onload = () => { entry.ok = true; entry.waiters.splice(0).forEach(fn => fn()); };
    entry.img.onerror = () => { entry.failed = true; entry.waiters.length = 0; };
    entry.img.src = path;
  }
  if (entry.ok) return entry.img;
  if (!entry.failed && onReady) entry.waiters.push(onReady);
  return null;
}
function pieceImagePath(name) {
  const image = shared.PIECE_IMAGES[name];
  return image ? `assets/${image}.jpg` : null;
}

const textureCache = new Map();  // signature -> CanvasTexture
let usedTextures = new Set();
function canvasTexture(signature, size, draw, imagePath) {
  usedTextures.add(signature);
  let tex = textureCache.get(signature);
  if (tex) return tex;
  const canvas = document.createElement("canvas");
  canvas.width = size[0]; canvas.height = size[1];
  const ctx = canvas.getContext("2d");
  tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
  tex.userData.cached = true;
  const redraw = () => {
    const img = imagePath ? getImage(imagePath, redraw) : null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    draw(ctx, img, canvas.width, canvas.height);
    tex.needsUpdate = true;
    invalidate(false);
  };
  redraw();
  textureCache.set(signature, tex);
  return tex;
}
function pruneTextures() {
  for (const [sig, tex] of textureCache) {
    if (!usedTextures.has(sig)) { tex.dispose(); textureCache.delete(sig); }
  }
  usedTextures = new Set();
}

function drawCover(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s, sh = h / s;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}
function outlined(ctx, text, x, y, size, fill = "#ffffff", stroke = "rgba(0,0,0,0.85)", weight = 900) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, size * 0.24); ctx.strokeStyle = stroke; ctx.strokeText(text, x, y);
  ctx.fillStyle = fill; ctx.fillText(text, x, y);
}
function badge(ctx, x, y, r, text, fill = "#facc15", ink = "#713f12") {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = r * 0.2; ctx.strokeStyle = "#713f12"; ctx.stroke();
  ctx.font = `900 ${r * 1.1}px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = ink; ctx.fillText(text, x, y + r * 0.06);
}
function arcText(ctx, text, cx, cy, radius, maxSize) {
  let size = maxSize;
  ctx.font = `900 ${size}px ${FONT}`;
  let total = ctx.measureText(text).width;
  const maxSpan = 176 * Math.PI / 180 * radius;
  if (total > maxSpan) { size = size * maxSpan / total; ctx.font = `900 ${size}px ${FONT}`; total = ctx.measureText(text).width; }
  let a = -Math.PI / 2 - total / radius / 2;
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  for (const ch of text) {
    const w = ctx.measureText(ch).width;
    const mid = a + w / 2 / radius;
    ctx.save();
    ctx.translate(cx + radius * Math.cos(mid), cy + radius * Math.sin(mid));
    ctx.rotate(mid + Math.PI / 2);
    ctx.lineWidth = size * 0.26; ctx.strokeStyle = "rgba(0,0,0,0.85)"; ctx.strokeText(ch, 0, 0);
    ctx.fillStyle = "#ffffff"; ctx.fillText(ch, 0, 0);
    ctx.restore();
    a += w / radius;
  }
}
function pieceStatus(p, forBuilding) {
  const turn = args ? args.turn : 0;
  // Héros soigné en attaquant ce tour : croix de soin visible par tous.
  if (p.healed_turn === turn && p.healed_amount > 0) return `✚ SOIGNÉ +${pfNumber(p.healed_amount)} PF`;
  if (p.frozen_until_turn && p.frozen_until_turn >= turn) return "❄ GELÉ";
  if (p.attack_order && p.attack_order.turn === turn) return "⚔ A FRAPPÉ";
  if (!forBuilding && p.invisible && !p.planted) return "👻 INVISIBLE";
  if (p.wait > 0) return `ATTENTE ${p.wait}`;
  if (!forBuilding && p.established) return p.reload > 0 ? `ÉTABLIE · RECHARGE ${p.reload}` : "ÉTABLIE";
  if (p.reload > 0) return `RECHARGE ${p.reload}`;
  if (!forBuilding && p.planted) return "PLANTÉ";
  if (p.blocked) return "BLOQUÉ";
  if (!forBuilding && p.cargo && p.cargo.length) return `${p.cargo.length} À BORD`;
  return null;
}

// Médaillon d'une unité (même mise en page que le pion 2D).
function unitTexture(p, ring) {
  const status = p.pf === null ? null : pieceStatus(p, false);
  const loot = p.loot || {};
  const sig = ["u", p.name, p.faction, p.pf, ring, p.dimmed ? 1 : 0, p.stack || 1, p.hero ? 1 : 0, p.attack_bonus || 0, status, loot.gold || 0, loot.mana || 0].join("|");
  return canvasTexture(sig, [256, 256], (ctx, img, S) => {
    const c = S / 2, R = c - 8, k = R / 36;
    const colors = factionColors(p);
    ctx.beginPath(); ctx.arc(c, c, R + 7, 0, Math.PI * 2); ctx.fillStyle = "#0b0f14"; ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.clip();
    if (img) {
      if (p.dimmed) ctx.filter = "grayscale(1) brightness(0.75)";
      drawCover(ctx, img, c - R, c - R, 2 * R, 2 * R);
      ctx.filter = "none";
    } else {
      ctx.fillStyle = p.dimmed ? "#9ca3af" : colors.fill; ctx.fillRect(0, 0, S, S);
      outlined(ctx, shared.shortName(p.name), c, c - 4 * k, 12 * k, colors.ink, "rgba(255,255,255,0.4)");
    }
    const shade = ctx.createLinearGradient(0, c - R, 0, c + R);
    shade.addColorStop(0, "rgba(0,0,0,0.72)"); shade.addColorStop(0.34, "rgba(0,0,0,0)");
    shade.addColorStop(0.66, "rgba(0,0,0,0)"); shade.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = shade; ctx.fillRect(0, 0, S, S);
    ctx.restore();
    ctx.beginPath(); ctx.arc(c, c, R - 2, 0, Math.PI * 2);
    ctx.lineWidth = ring === "#facc15" ? 16 : 12; ctx.strokeStyle = ring; ctx.stroke();
    arcText(ctx, p.name.toUpperCase(), c, c, R - 9 * k, 10.5 * k);
    if (p.pf !== null && p.pf !== undefined) outlined(ctx, `${pfNumber(p.pf)} PF`, c, c + R - 10 * k, 12.5 * k);
    if (p.attack_bonus) outlined(ctx, `⚔ +${String(p.attack_bonus).replace(".", ",")} ATT`, c, c + R - 22 * k, 8 * k);
    if (status) outlined(ctx, status, c, c + R - (p.attack_bonus ? 32 : 22) * k, 7.5 * k);
    if (p.name === "Super Errant" || p.name === "Super Ravageur") badge(ctx, c - R * 0.9, c + 2, 11 * k, "S");
    if (p.hero) badge(ctx, c - R * 0.9, c + 2, 10 * k, "★");
    if (p.stack > 1) badge(ctx, c + R * 0.9, c + 2, 11 * k, `×${p.stack}`, "#facc15", "#1c1917");
    if (loot.gold || loot.mana) {
      const label = loot.gold ? `💰 ${loot.gold}` : `🔮 ${loot.mana}`;
      ctx.fillStyle = loot.gold ? "#facc15" : "#c4b5fd";
      ctx.beginPath(); ctx.roundRect(c - 26 * k, 6, 52 * k, 19 * k, 9 * k); ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = "#1c1917"; ctx.stroke();
      outlined(ctx, label, c, 6 + 9.5 * k, 10 * k, "#1c1917", "rgba(255,255,255,0)");
    }
  }, pieceImagePath(p.name));
}

// Dessus d'un bâtiment : illustration, nom vertical, PF.
function buildingTopTexture(p, ring) {
  const status = pieceStatus(p, true);
  const sig = ["bt", p.name, p.kind, p.faction, p.pf, ring, p.dimmed ? 1 : 0, status].join("|");
  return canvasTexture(sig, [256, 256], (ctx, img, S) => {
    const k = S / 66;
    const colors = factionColors(p);
    ctx.fillStyle = "#0b0f14"; ctx.fillRect(0, 0, S, S);
    if (img) {
      if (p.dimmed) ctx.filter = "grayscale(1) brightness(0.75)";
      drawCover(ctx, img, 0, 0, S, S);
      ctx.filter = "none";
    } else {
      ctx.fillStyle = p.dimmed ? "#9ca3af" : colors.fill; ctx.fillRect(0, 0, S, S);
    }
    const side = ctx.createLinearGradient(0, 0, S, 0);
    side.addColorStop(0, "rgba(0,0,0,0.75)"); side.addColorStop(0.3, "rgba(0,0,0,0)");
    ctx.fillStyle = side; ctx.fillRect(0, 0, S, S);
    const shade = ctx.createLinearGradient(0, 0, 0, S);
    shade.addColorStop(0, "rgba(0,0,0,0.45)"); shade.addColorStop(0.34, "rgba(0,0,0,0)");
    shade.addColorStop(0.66, "rgba(0,0,0,0)"); shade.addColorStop(1, "rgba(0,0,0,0.45)");
    ctx.fillStyle = shade; ctx.fillRect(0, 0, S, S);
    ctx.lineWidth = ring === "#facc15" ? 22 : 16; ctx.strokeStyle = ring; ctx.strokeRect(0, 0, S, S);
    // Nom vertical, lu de bas en haut.
    const label = p.name.toUpperCase();
    ctx.save(); ctx.translate(9 * k + 6, S / 2); ctx.rotate(-Math.PI / 2);
    let size = 10.5 * k;
    ctx.font = `900 ${size}px ${FONT}`;
    const room = S - 30;
    const w = ctx.measureText(label).width;
    if (w > room) size *= room / w;
    outlined(ctx, label, 0, 0, size);
    ctx.restore();
    if (p.kind === "base" || p.hero) badge(ctx, S - 12 * k, 12 * k, 9 * k, "★");
    outlined(ctx, `${pfNumber(p.pf)} PF`, S / 2 + 5 * k, S - 9 * k, 12 * k);
    if (status) outlined(ctx, status, S / 2 + 5 * k, S - 21 * k, 7.5 * k);
  }, pieceImagePath(p.name));
}
function buildingSideTexture(p, ring) {
  const sig = ["bs", p.name, p.faction, ring, p.dimmed ? 1 : 0].join("|");
  return canvasTexture(sig, [128, 128], (ctx, img, S) => {
    const colors = factionColors(p);
    if (img) {
      if (p.dimmed) ctx.filter = "grayscale(1) brightness(0.7)";
      drawCover(ctx, img, 0, 0, S, S);
      ctx.filter = "none";
      ctx.fillStyle = "rgba(0,0,0,0.25)"; ctx.fillRect(0, 0, S, S);
    } else {
      ctx.fillStyle = p.dimmed ? "#9ca3af" : colors.fill; ctx.fillRect(0, 0, S, S);
    }
    ctx.lineWidth = 12; ctx.strokeStyle = ring; ctx.strokeRect(0, 0, S, S);
  }, pieceImagePath(p.name));
}

// Étiquette texte (sprite toujours tourné vers la caméra).
// lines : [{ text | segments:[{text,color}], color, size }]
function textSprite(lines, opt = {}) {
  const scale = 3;
  const pad = (opt.pad ?? 8) * scale;
  const measure = document.createElement("canvas").getContext("2d");
  const rows = lines.map(line => {
    const size = (line.size || 16) * scale;
    measure.font = `${line.weight || 900} ${size}px ${FONT}`;
    const segs = line.segments || [{ text: line.text, color: line.color || "#ffffff" }];
    const widths = segs.map(s => measure.measureText(s.text).width);
    return { size, segs, widths, width: widths.reduce((a, b) => a + b, 0), weight: line.weight || 900 };
  });
  const lineGap = 4 * scale;
  const W = Math.ceil(Math.max(...rows.map(r => r.width)) + 2 * pad + 8);
  const H = Math.ceil(rows.reduce((a, r) => a + r.size, 0) + lineGap * (rows.length - 1) + 2 * pad * 0.7);
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (opt.bg) {
    ctx.fillStyle = opt.bg;
    ctx.beginPath(); ctx.roundRect(2, 2, W - 4, H - 4, Math.min(H / 2, 14 * scale)); ctx.fill();
    if (opt.border) { ctx.lineWidth = 2 * scale; ctx.strokeStyle = opt.border; ctx.stroke(); }
  }
  let y = pad * 0.7;
  rows.forEach(row => {
    let x = W / 2 - row.width / 2;
    ctx.font = `${row.weight} ${row.size}px ${FONT}`;
    ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.lineJoin = "round";
    row.segs.forEach((seg, i) => {
      if (!opt.bg || opt.outline) {
        ctx.lineWidth = row.size * 0.22; ctx.strokeStyle = opt.outlineColor || pfOutline(seg.color); ctx.strokeText(seg.text, x, y + row.size / 2);
      }
      ctx.fillStyle = seg.color; ctx.fillText(seg.text, x, y + row.size / 2);
      x += row.widths[i];
    });
    y += row.size + lineGap;
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: opt.depthTest !== false, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  const h = opt.height || 0.3 * rows.length;
  sprite.scale.set(h * W / H, h, 1);
  sprite.center.set(0.5, opt.anchorBottom ? 0 : 0.5);
  sprite.renderOrder = opt.renderOrder || 5;
  return sprite;
}

// ------------------------------------------------------------
// GÉOMÉTRIES PARTAGÉES
// ------------------------------------------------------------
let G = null;
function hexShape(r) {
  const shape = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    if (i === 0) shape.moveTo(r * Math.cos(a), r * Math.sin(a)); else shape.lineTo(r * Math.cos(a), r * Math.sin(a));
  }
  shape.closePath();
  return shape;
}
function hexRingGeo(r, w) {
  const shape = hexShape(r);
  const hole = new THREE.Path();
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3, rr = r - w;
    if (i === 0) hole.moveTo(rr * Math.cos(a), rr * Math.sin(a)); else hole.lineTo(rr * Math.cos(a), rr * Math.sin(a));
  }
  hole.closePath();
  shape.holes.push(hole);
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);   // dans le plan du sol, face vers le haut
  return shareGeo(geo);
}
function buildSharedGeometries() {
  const hexFill = new THREE.ShapeGeometry(hexShape(TILE_R - 0.03));
  hexFill.rotateX(-Math.PI / 2);
  G = {
    hexFill: shareGeo(hexFill),
    ringOuter: hexRingGeo(TILE_R - 0.02, 0.08),
    ringInner: hexRingGeo(TILE_R - 0.16, 0.06),
    ringHover: hexRingGeo(TILE_R - 0.01, 0.06),
    pedestal: shareGeo(new THREE.CylinderGeometry(0.5, 0.56, 0.1, 48)),
    squarePedestal: shareGeo(new THREE.BoxGeometry(0.9, 0.1, 0.9)),
    rim: shareGeo(new THREE.CylinderGeometry(0.66, 0.66, 0.06, 56).rotateX(Math.PI / 2)),
    disc: shareGeo(new THREE.CircleGeometry(0.635, 56)),
    selRing: shareGeo(new THREE.TorusGeometry(0.62, 0.045, 8, 56).rotateX(Math.PI / 2)),
    pole: shareGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.5, 6)),
    flag: shareGeo(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.26, -0.07, 0), new THREE.Vector3(0, -0.15, 0)])),
    puff: shareGeo(new THREE.SphereGeometry(1, 10, 8)),
    rock: shareGeo(new THREE.DodecahedronGeometry(0.11, 0)),
    shaft: shareGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.45, 6).rotateX(Math.PI / 2)),
    tip: shareGeo(new THREE.ConeGeometry(0.05, 0.12, 8).rotateX(Math.PI / 2).translate(0, 0, 0.28)),
    bar: shareGeo(new THREE.BoxGeometry(0.85, 0.03, 0.12)),
    hitBox: shareGeo(new THREE.CylinderGeometry(0.45, 0.45, MODEL_HEIGHT + 0.1, 8).translate(0, (MODEL_HEIGHT + 0.1) / 2, 0)),
  };
  G.flag.setIndex([0, 1, 2]);
  G.flag.computeVertexNormals();
}

// Texture ronde et floue pour les particules (poussière, feu, magie).
let puffTexture = null;
function getPuffTexture() {
  if (puffTexture) return puffTexture;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.45, "rgba(255,255,255,0.7)"); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  puffTexture = new THREE.CanvasTexture(canvas);
  puffTexture.userData.cached = true;
  return puffTexture;
}

// ------------------------------------------------------------
// INTERFACE (DOM)
// ------------------------------------------------------------
const CSS = `
#lw3d { position: relative; width: 100%; border: 1px solid #0f2233; border-radius: 10px; overflow: hidden; background: #16324a; user-select: none; }
#lw3d-stage { position: relative; width: 100%; height: 640px; }
#lw3d-stage canvas { display: block; width: 100%; height: 100%; outline: none; touch-action: none; }
#lw3d.locked #lw3d-stage { opacity: 0.85; }
#lw3d-info { padding: 7px 10px; color: #f4efd8; font: 700 13px ${FONT}; background: #10243a; display: flex; justify-content: space-between; gap: 12px; }
#lw3d-info .hint { color: #9fb3c8; font-weight: 600; white-space: nowrap; }
#lw3d-tools { position: absolute; top: 12px; right: 12px; z-index: 20; display: flex; gap: 4px; background: rgba(10,18,28,0.72); padding: 4px; border-radius: 9px; }
#lw3d-tools button { min-width: 32px; height: 32px; border: 0; border-radius: 6px; background: #f4efd8; color: #172033; font: 900 15px ${FONT}; cursor: pointer; padding: 0 6px; }
#lw3d-tools button:hover { background: #ffffff; }
#lw3d-tools button.off { opacity: 0.5; }
#lw3d-tools select { height: 32px; border: 0; border-radius: 6px; background: #f4efd8; color: #172033; font: 800 14px ${FONT}; cursor: pointer; padding: 0 4px; }
#lw3d-overlay { position: absolute; inset: 0; pointer-events: none; z-index: 10; overflow: hidden; }
.lw3d-banner { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); max-width: 80%; padding: 6px 16px; border-radius: 16px; background: rgba(12,18,28,0.85); color: #fff; font: 800 14px ${FONT}; border: 2.5px solid #dc2626; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: opacity .3s; }
.lw3d-phase { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%) scale(0.86); opacity: 0; transition: opacity .32s ease, transform .32s ease; display: flex; align-items: center; gap: 22px; padding: 18px 44px 18px 22px; border-radius: 12px; border: 5px solid #e7b93e; box-shadow: 0 10px 40px rgba(0,0,0,0.6), inset 0 0 0 2px rgba(253,230,138,0.6); font-family: Cinzel, Georgia, 'Times New Roman', serif; color: #fff; text-align: center; }
.lw3d-phase.show { opacity: 1; transform: translate(-50%,-50%) scale(1); }
.lw3d-phase .medal { width: 78px; height: 78px; border-radius: 50%; display: grid; place-items: center; font-size: 44px; color: #fde68a; border: 4px solid #e7b93e; }
.lw3d-phase .title { font-size: 38px; font-weight: 900; letter-spacing: 0.06em; text-shadow: 0 3px 6px rgba(0,0,0,0.6); }
.lw3d-phase .turn { font-size: 18px; font-weight: 800; color: #fde68a; letter-spacing: 0.15em; margin-top: 4px; }
.lw3d-notice { position: absolute; left: 50%; top: 45%; transform: translate(-50%,-50%); padding: 18px 34px; border-radius: 18px; background: rgba(127,29,29,0.94); border: 4px solid #facc15; text-align: center; font-family: ${FONT}; transition: opacity .4s; }
.lw3d-notice .t { font-size: 28px; font-weight: 900; color: #fff; }
.lw3d-notice .l { font-size: 18px; font-weight: 800; color: #fde68a; margin-top: 8px; }
.lw3d-victory { position: absolute; inset: 0; background: rgba(0,0,0,0.5); display: flex; flex-direction: column; align-items: center; gap: 18px; padding-top: 4%; }
.lw3d-victory .ribbon { padding: 16px 44px; border-radius: 14px; border: 6px solid #facc15; font: 900 34px ${FONT}; color: #fff; text-shadow: 0 3px 6px rgba(0,0,0,0.75); max-width: 86%; text-align: center; }
.lw3d-victory img { max-height: 62%; max-width: 60%; border-radius: 16px; border: 6px solid #b8913f; box-shadow: 0 12px 40px rgba(0,0,0,0.6); }
#lw3d-card { position: absolute; z-index: 30; width: 280px; pointer-events: none; background: linear-gradient(180deg,rgba(52,36,20,0.95),rgba(22,15,9,0.95)); color: #f6e4b8; border: 2px solid #d9b45f; border-radius: 12px; padding: 10px 12px; box-shadow: 0 10px 26px rgba(0,0,0,0.6); font-family: 'EB Garamond', Georgia, serif; font-size: 14px; line-height: 1.35; }
`;

function buildDom(container) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
  host = document.createElement("div");
  host.id = "lw3d";
  host.innerHTML = `
    <div id="lw3d-stage">
      <div id="lw3d-tools">
        <button type="button" data-act="out" title="Dézoomer">−</button>
        <button type="button" data-act="in" title="Zoomer">+</button>
        <button type="button" data-act="reset" title="Vue de départ">⟲</button>
        <select id="lw3d-angle" title="Orientation de la vue (tourne autour du centre de l'écran)">
          <option value="" disabled>Vue libre</option>
          ${[0, 45, 90, 135, 180, 225, 270, 315].map(a => `<option value="${a}">↻ ${a}°${a === 0 ? " (départ)" : ""}</option>`).join("")}
        </select>
        <button type="button" data-act="top" title="Vue de dessus">⬒</button>
        <button type="button" data-act="props" title="Décors 3D (arbres, rochers, ressources)">🌲</button>
        <button type="button" data-act="full" title="Plein écran">⛶</button>
      </div>
      <div id="lw3d-overlay"></div>
    </div>
    <div id="lw3d-info"><span class="msg">Clique sur une case ou une pièce.</span><span class="hint">Glisser : déplacer · Clic droit + glisser : tourner · Molette : zoom</span></div>`;
  container.appendChild(host);
  stage = host.querySelector("#lw3d-stage");
  info = host.querySelector("#lw3d-info .msg");
  overlay = host.querySelector("#lw3d-overlay");
  toolbar = host.querySelector("#lw3d-tools");
  toolbar.querySelector('[data-act="props"]').classList.toggle("off", !showProps);
  angleSelect = toolbar.querySelector("#lw3d-angle");
  angleSelect.addEventListener("change", () => {
    if (angleSelect.value !== "") rotateViewTo(Number(angleSelect.value));
    angleSelect.blur();   // les flèches du clavier ne changent pas la vue par accident
  });
  toolbar.addEventListener("click", event => {
    const btn = event.target.closest("button");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "in") dolly(0.8);
    else if (act === "out") dolly(1.25);
    else if (act === "reset") resetCamera(false);
    else if (act === "top") resetCamera(true);
    else if (act === "props") {
      showProps = !showProps;
      if (propsGroup) propsGroup.visible = showProps;
      invalidate();
      btn.classList.toggle("off", !showProps);
      try { sessionStorage.setItem("lw3d_props", showProps ? "1" : "0"); } catch (e) { /* ignoré */ }
    } else if (act === "full") {
      try {
        if (document.fullscreenElement) document.exitFullscreen();
        else host.requestFullscreen();
      } catch (e) { /* plein écran refusé */ }
    }
  });
  document.addEventListener("fullscreenchange", () => setTimeout(resize, 50));
}

function setInfo(text) { if (info) info.textContent = text; }

// ------------------------------------------------------------
// SCÈNE
// ------------------------------------------------------------
function buildScene() {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Couleurs fidèles au plateau 2D : la courbe « Neutral » (Khronos PBR
  // Neutral) garde teintes et saturation et n'adoucit que les reflets trop
  // forts (pas de couleurs brûlées ni saturées).
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  stage.insertBefore(renderer.domElement, stage.firstChild);

  scene = new THREE.Scene();
  scene.background = new THREE.Color("#1a2a3a");
  // Brouillard très lointain : il ne délave plus le fond du plateau.
  scene.fog = new THREE.Fog("#1a2a3a", 120, 260);

  camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 400);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = false;
  controls.minDistance = 5;
  controls.maxDistance = 75;
  controls.maxPolarAngle = Math.PI * 0.44;
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.addEventListener("end", () => { saveCamera(); invalidate(); syncAngleSelect(); });
  controls.addEventListener("change", () => {
    // Le centre de la vue reste au-dessus du plateau.
    const t = controls.target;
    t.x = clamp(t.x, -2, 38); t.z = clamp(t.z, -2, 30); t.y = 0;
  });

  // Lumières à l'échelle physique de three.js (une surface éclairée renvoie
  // sa couleur × éclairement / π) : le dessus des cases rend ~100 % de la
  // couleur de l'image, comme en 2D, et les flancs restent ombrés.
  // Lumières presque blanches : une lumière teintée (soleil orangé, sol
  // vert) salit et sature les couleurs de l'image.
  scene.add(new THREE.HemisphereLight("#ffffff", "#8c8a80", 1.0));
  const sun = new THREE.DirectionalLight("#fffcf6", 2.35);
  sun.position.set(boardCenter.x - 14, 34, boardCenter.z - 10);
  sun.target.position.copy(boardCenter);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -28; sc.right = 28; sc.top = 24; sc.bottom = -24; sc.near = 5; sc.far = 90;
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  scene.add(new THREE.AmbientLight("#ffffff", 0.3));

  raycaster = new THREE.Raycaster();
  boardGroup = new THREE.Group();
  propsGroup = new THREE.Group();
  propsGroup.visible = showProps;
  hlLayer = new THREE.Group();
  marksLayer = new THREE.Group();
  pieceLayer = new THREE.Group();
  fxLayer = new THREE.Group();
  scene.add(boardGroup, propsGroup, hlLayer, marksLayer, pieceLayer, fxLayer);
  buildSharedGeometries();

  hoverRing = new THREE.Mesh(G.ringHover, new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.9, depthWrite: false }));
  hoverRing.material.userData.shared = true;
  hoverRing.visible = false;
  hoverRing.renderOrder = 3;
  scene.add(hoverRing);

  // Le sol du plateau n'est plus l'image 2D : il est généré à partir du
  // terrain des cases (voir makeBoardTexture), à chaque nouvelle carte.
  bindPointer();
  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(host);
  window.addEventListener("resize", resize);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) invalidate(); });
}

// ------------------------------------------------------------
// SOL DU PLATEAU GÉNÉRÉ (sans l'image 2D) : mer et hauts-fonds, plages de
// sable clair le long des côtes, puis le sol de chaque terrain (prairie,
// sous-bois, roche, terre aurifère, sol volcanique), et la grille des cases.
// Même repère que l'ancienne image (BG) : les UV des cases ne changent pas.
// ------------------------------------------------------------
const GROUND = { scale: 1.0 };    // 4096 × 3072 pixels pour tout le plateau
const TILE = 256;
let noiseTile = null;
function tileNoise() {
  if (noiseTile) return noiseTile;
  // Bruit répétable (fBm) sur une tuile de 256 × 256, réutilisé partout.
  noiseTile = new Float32Array(TILE * TILE);
  const P = 8;
  const np = (x, y, p) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const h = (i, j) => hash2(((i % p) + p) % p + 1000, ((j % p) + p) % p + 2000);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    let n = 0, amp = 0.5, norm = 0;
    for (let o = 0, p = P; o < 4; o++, p *= 2) { n += amp * np(x / TILE * p, y / TILE * p, p); norm += amp; amp *= 0.5; }
    noiseTile[y * TILE + x] = n / norm;
  }
  return noiseTile;
}
const noiseAt = (x, y) => noiseTile[((y | 0) & 255) * TILE + ((x | 0) & 255)];

// Tuile de matière : deux couleurs mêlées par le bruit, plus des taches.
function groundTile(base, alt, opt = {}) {
  const n = tileNoise();
  const c = document.createElement("canvas");
  c.width = c.height = TILE;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(TILE, TILE);
  const A = new THREE.Color(base), B = new THREE.Color(alt), col = new THREE.Color();
  const speck = opt.speck ? new THREE.Color(opt.speck) : null;
  const crack = opt.crack ? new THREE.Color(opt.crack) : null;
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const i = y * TILE + x;
    const v = n[i], fine = n[((y * 7) & 255) * TILE + ((x * 7 + 31) & 255)];
    col.copy(A).lerp(B, clamp((v - 0.5) * (opt.contrast || 1.6) + 0.5 + (fine - 0.5) * 0.35, 0, 1));
    if (speck && hash2(x + 17, y * 3 + 5) > (opt.speckRate ? 1 - opt.speckRate : 0.965)) col.lerp(speck, 0.55);
    if (crack) {
      // Fissures de lave : creux étroits d'un bruit « ridged », lumineux.
      const r = Math.abs(2 * n[((y * 3) & 255) * TILE + ((x * 3 + 77) & 255)] - 1);
      col.lerp(crack, 1 - smooth01(0.0, 0.07, r));
    }
    img.data[4 * i] = col.r * 255; img.data[4 * i + 1] = col.g * 255; img.data[4 * i + 2] = col.b * 255; img.data[4 * i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
let groundTiles = null;
function getGroundTiles() {
  if (groundTiles) return groundTiles;
  groundTiles = {
    plain: groundTile("#9cbf62", "#6f9846", { speck: "#c2dc82", speckRate: 0.09, contrast: 1.3 }),
    forest: groundTile("#5a7536", "#3a5426", { speck: "#6b4a26", speckRate: 0.06 }),
    mountain: groundTile("#8d8476", "#5f574d", { speck: "#b3aa9b", speckRate: 0.05 }),
    gold: groundTile("#d6b24e", "#a77b26", { speck: "#fff2a8", speckRate: 0.04 }),
    mana: groundTile("#3d2a25", "#241714", { crack: "#ff7a1a", contrast: 1.2 }),
    sea: groundTile("#2c6e9e", "#1d527d", { contrast: 1.2 }),
    sand: groundTile("#f3e6b8", "#e6d394", { speck: "#fffaf0", speckRate: 0.05, contrast: 1.0 }),
    wet: groundTile("#d9c48c", "#c4ad74", { contrast: 1.0 }),
  };
  return groundTiles;
}

// Tuiles photo fournies (images « seamless », répétées sur tout le plateau) :
// elles remplacent la matière générée du terrain correspondant. Fichier absent :
// la matière générée reste. Le sable mouillé est tiré de la tuile de plage.
const GROUND_PHOTOS = {
  plain: "assets/sol/prairie.jpg",
  sand: "assets/sol/plage.jpg",
};
const PHOTO_REPEAT_PX = 420;   // taille d'une tuile sur le sol (une case ≈ 156 px de large)
let groundPhotosPromise = null;
function loadGroundPhotos() {
  if (groundPhotosPromise) return groundPhotosPromise;
  groundPhotosPromise = Promise.all(Object.entries(GROUND_PHOTOS).map(([kind, path]) => new Promise(done => {
    const img = new Image();
    img.onload = () => {
      const tiles = getGroundTiles();
      const c = document.createElement("canvas");
      c.width = c.height = PHOTO_REPEAT_PX;
      c.getContext("2d").drawImage(img, 0, 0, PHOTO_REPEAT_PX, PHOTO_REPEAT_PX);
      tiles[kind] = c;
      if (kind === "sand") {
        const w = document.createElement("canvas");
        w.width = w.height = PHOTO_REPEAT_PX;
        const wctx = w.getContext("2d");
        wctx.filter = "brightness(0.8) saturate(1.1)";
        wctx.drawImage(c, 0, 0);
        tiles.wet = w;
      }
      done();
    };
    img.onerror = () => done();          // pas de tuile fournie : matière générée
    img.src = path;
  })));
  return groundPhotosPromise;
}

// Tuiles hexagonales illustrées (une par case) : prairie (parfois des
// collines pour varier), forêt, montagne. Fichier absent : matière générée.
const HEX_PHOTOS = {
  prairie: "assets/sol/hex_prairie.jpg",
  collines: "assets/sol/hex_collines.jpg",
  foret: "assets/sol/hex_foret.jpg",
  montagne: "assets/sol/hex_montagne.jpg",
};
const hexPhotos = {};
let hexPhotosPromise = null;
function loadHexPhotos() {
  if (hexPhotosPromise) return hexPhotosPromise;
  hexPhotosPromise = Promise.all(Object.entries(HEX_PHOTOS).map(([name, path]) => new Promise(done => {
    const img = new Image();
    img.onload = () => { hexPhotos[name] = img; done(); };
    img.onerror = () => done();
    img.src = path;
  })));
  return hexPhotosPromise;
}
function hexPhotosReady() { return Object.keys(hexPhotos).length > 0; }
function hexPhotoFor(kind, q, r) {
  if (kind === "plain") {
    if (hexPhotos.collines && rand(q, r, 91) < 0.22) return hexPhotos.collines;
    return hexPhotos.prairie || null;
  }
  if (kind === "forest") return hexPhotos.foret || null;
  if (kind === "mountain") return hexPhotos.montagne || null;
  return null;
}
const LAND = new Set(["plain", "forest", "mountain", "gold", "mana"]);

function makeBoardTexture(a) {
  const s = GROUND.scale, R = BG.radius * s;
  const W = Math.round(BG.width * s), H = Math.round(BG.height * s);
  const px = (x, z) => [(BG.a1x + x * BG.radius) * s, (BG.a1y + z * BG.radius) * s];
  const hexPath = (ctx, q, r, rad) => {
    const c = cellXZ(q, r);
    const [cx, cy] = px(c.x, c.z);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = i * Math.PI / 3;
      const x = cx + rad * Math.cos(ang), y = cy + rad * Math.sin(ang);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
  };
  const tiles = getGroundTiles();
  const kinds = a.cells.map(([q, r]) => terrainKind(a.terrain[keyOf(q, r)], a.resources[keyOf(q, r)]));
  const make = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };

  // 1. Sol de chaque case (cases légèrement débordantes : pas de jour).
  const terrainC = make(), tctx = terrainC.getContext("2d");
  tctx.fillStyle = tctx.createPattern(tiles.sea, "repeat");
  tctx.fillRect(0, 0, W, H);
  a.cells.forEach(([q, r], i) => {
    const kind = kinds[i];
    if (!LAND.has(kind)) return;
    const photo = hexPhotoFor(kind, q, r);
    hexPath(tctx, q, r, R * 1.02);
    if (photo) {
      // Tuile hexagonale illustrée : une par case, tournée d'un multiple de
      // 60° (même forme) pour que les cases voisines ne se ressemblent pas.
      const c = cellXZ(q, r);
      const [cx, cy] = px(c.x, c.z);
      tctx.save();
      tctx.clip();
      tctx.translate(cx, cy);
      tctx.rotate(Math.floor(rand(q, r, 90) * 6) * Math.PI / 3);
      // Un peu plus grande que la case : le liseré de la tuile reste dehors.
      const w = 2 * R * 1.1, h = SQRT3 * R * 1.1;
      tctx.drawImage(photo, -w / 2, -h / 2, w, h);
      tctx.restore();
    } else {
      tctx.fillStyle = tctx.createPattern(tiles[kind], "repeat");
      tctx.fill();
    }
  });
  // Transitions douces entre terrains voisins (légères avec les tuiles
  // illustrées, pour garder leurs détails).
  const softC = make(), sctx = softC.getContext("2d");
  sctx.filter = `blur(${Math.max(1, Math.round(R * (hexPhotosReady() ? 0.025 : 0.08)))}px)`;
  sctx.drawImage(terrainC, 0, 0);

  // 2. Masque des terres, flouté : donne la distance à la côte.
  // (Masque net d'abord, puis flouté d'un bloc : un flou case par case
  // ferait apparaître du sable entre deux cases de terre.)
  const sharpC = make(), shctx = sharpC.getContext("2d");
  shctx.fillStyle = "#000"; shctx.fillRect(0, 0, W, H);
  shctx.fillStyle = "#fff";
  a.cells.forEach(([q, r], i) => { if (LAND.has(kinds[i])) { hexPath(shctx, q, r, R * 1.02); shctx.fill(); } });
  const maskC = make(), mctx = maskC.getContext("2d");
  mctx.fillStyle = "#000"; mctx.fillRect(0, 0, W, H);
  mctx.filter = `blur(${Math.round(R * 0.42)}px)`;
  mctx.drawImage(sharpC, 0, 0);

  // 3. Mélange pixel par pixel : eau profonde → hauts-fonds → écume →
  // sable mouillé → plage → sol du terrain.
  const out = make(), octx = out.getContext("2d");
  const fill = (tile) => { const c = make(), x = c.getContext("2d"); x.fillStyle = x.createPattern(tile, "repeat"); x.fillRect(0, 0, W, H); return x.getImageData(0, 0, W, H).data; };
  const sand = fill(tiles.sand), wet = fill(tiles.wet);
  const ter = sctx.getImageData(0, 0, W, H).data;
  const mask = mctx.getImageData(0, 0, W, H).data;
  tileNoise();
  const img = octx.createImageData(W, H), o = img.data;
  const deep = [24, 78, 120], shallow = [72, 172, 190], foam = [240, 248, 250];
  const mix = (a1, b1, t) => a1 + (b1 - a1) * t;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = 4 * (y * W + x);
      // Côte irrégulière : le bruit déplace un peu le rivage.
      const m = mask[i] / 255 + (noiseAt(x * 0.7, y * 0.7) - 0.5) * 0.16;
      let r, g, b;
      if (m < 0.3) {
        // Eau : hauts-fonds turquoise près des côtes, rides du bruit.
        const t = smooth01(0.0, 0.28, m);
        const ripple = (noiseAt(x * 2.1 + 40, y * 1.3) - 0.5) * 22;
        r = mix(ter[i], shallow[0], t * 0.85) + ripple * 0.4;
        g = mix(ter[i + 1], shallow[1], t * 0.85) + ripple * 0.6;
        b = mix(ter[i + 2], shallow[2], t * 0.85) + ripple;
        const f = smooth01(0.245, 0.295, m) * (0.75 + 0.25 * noiseAt(x * 3, y * 3));   // écume
        r = mix(r, foam[0], f); g = mix(g, foam[1], f); b = mix(b, foam[2], f);
      } else if (m < 0.76) {
        // Plage : sable mouillé au bord de l'eau, puis sable clair.
        const w = 1 - smooth01(0.3, 0.38, m);
        r = mix(sand[i], wet[i], w); g = mix(sand[i + 1], wet[i + 1], w); b = mix(sand[i + 2], wet[i + 2], w);
        // Fondu vers l'herbe en haut de plage.
        const t = smooth01(0.68, 0.76, m);
        r = mix(r, ter[i], t); g = mix(g, ter[i + 1], t); b = mix(b, ter[i + 2], t);
      } else {
        r = ter[i]; g = ter[i + 1]; b = ter[i + 2];
      }
      o[i] = r; o[i + 1] = g; o[i + 2] = b; o[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);

  // 4. Grille des cases : fine et sombre sur terre, claire sur l'eau.
  octx.lineJoin = "round";
  a.cells.forEach(([q, r], i) => {
    const land = LAND.has(kinds[i]);
    octx.strokeStyle = land ? "rgba(28,32,16,0.42)" : "rgba(255,255,255,0.16)";
    octx.lineWidth = land ? Math.max(1.5, R * 0.035) : Math.max(1, R * 0.025);
    hexPath(octx, q, r, R); octx.stroke();
  });
  // Ligne de partage du plateau (A17 → Y1), en pointillés.
  const [x1, y1] = px(cellXZ(0, 16).x, cellXZ(0, 16).z), [x2, y2] = px(cellXZ(24, -12).x, cellXZ(24, -12).z);
  octx.setLineDash([R * 0.45, R * 0.3]);
  octx.strokeStyle = "rgba(15,15,15,0.8)";
  octx.lineWidth = Math.max(2, R * 0.07);
  octx.beginPath(); octx.moveTo(x1, y1); octx.lineTo(x2, y2); octx.stroke();

  const tex = new THREE.CanvasTexture(out);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
  tex.userData.cached = true;
  return tex;
}
// Sol régénéré seulement si la carte change (pas pour une mine qui s'épuise).
// Sol précalculé : image fabriquée une fois (tools/cuire_plateau.py) à partir
// des tuiles. Chargée telle quelle : rapide. Absente : sol fabriqué ici,
// une seule fois, quand toutes les tuiles sont chargées.
// Ordre : plateau illustré fourni (même grille que le jeu), puis sol
// précalculé à partir des tuiles, puis sol fabriqué ici.
const BAKED_GROUNDS = ["assets/sol/plateau_illustre.jpg", "assets/sol/plateau3d.jpg"];
let groundSignature = null;
let bakedState = null;            // null, "loading", "ok", "failed"
function useTexture(tex) {
  if (boardTexture && boardTexture !== tex) boardTexture.dispose();
  boardTexture = tex;
  applyBoardTexture();
}
function generateGround(a) {
  const sig = JSON.stringify([a.cells.length, a.terrain, Object.entries(a.resources).map(([k, v]) => [k, v && v[0]])]);
  if (sig === groundSignature) return;
  groundSignature = sig;
  Promise.all([loadHexPhotos(), loadGroundPhotos()]).then(() => {
    if (groundSignature === sig && args) useTexture(makeBoardTexture(args));
  });
}
function refreshBoardTexture(a) {
  if (bakedState === "ok") return;
  if (bakedState === "failed") { generateGround(a); return; }
  if (bakedState === "loading") return;
  bakedState = "loading";
  const tryLoad = (i) => {
    if (i >= BAKED_GROUNDS.length) {
      bakedState = "failed";
      if (args) generateGround(args);
      return;
    }
    new THREE.TextureLoader().load(BAKED_GROUNDS[i], tex => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
      tex.userData.cached = true;
      bakedState = "ok";
      useTexture(tex);
    }, undefined, () => tryLoad(i + 1));
  };
  tryLoad(0);
}
// Fabrication de l'image précalculée (appelée par tools/cuire_plateau.py).
window.lwBakeGround = async () => {
  await Promise.all([loadHexPhotos(), loadGroundPhotos()]);
  const tex = makeBoardTexture(args);
  const url = tex.image.toDataURL("image/jpeg", 0.92);
  tex.dispose();
  return url;
};
function applyBoardTexture() {
  if (!boardTexture) return;
  invalidate();
  topMaterials.forEach(m => { m.map = boardTexture; m.color.set("#ffffff"); m.needsUpdate = true; });
}

function stageHeight() {
  if (document.fullscreenElement === host) return window.innerHeight - 40;
  const width = host.clientWidth || 900;
  let parentH = 900;
  try { parentH = window.parent.innerHeight || parentH; } catch (e) { /* ignoré */ }
  return Math.round(clamp(width * 0.64, 420, Math.max(420, parentH - 150)));
}
let lastHeight = 0;
function resize() {
  if (!renderer || !running) return;
  const h = stageHeight();
  stage.style.height = `${h}px`;
  const w = stage.clientWidth || 900;
  renderer.setSize(w, h, false);
  invalidate();
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const total = Math.ceil(host.getBoundingClientRect().height) + 8;
  if (total !== lastHeight) {
    lastHeight = total;
    shared.send("streamlit:setFrameHeight", { height: total });
  }
}

// --- Caméra -------------------------------------------------
function defaultCamera(top) {
  const t = boardCenter.clone();
  const pos = top ? new THREE.Vector3(t.x, 40, t.z + 0.01) : new THREE.Vector3(t.x, 19, t.z + 20);
  return { pos, target: t };
}
function saveCamera() {
  saveJSON("lw3d_camera", { p: camera.position.toArray(), t: controls.target.toArray() });
}
function restoreCamera() {
  const saved = loadJSON("lw3d_camera", null);
  if (saved && saved.p && saved.t) {
    camera.position.fromArray(saved.p);
    controls.target.fromArray(saved.t);
  } else {
    const d = defaultCamera(false);
    camera.position.copy(d.pos); controls.target.copy(d.target);
  }
  controls.update();
}
function flyTo(pos, target, ms = 650) {
  const p0 = camera.position.clone(), t0 = controls.target.clone();
  tween(ms, t => {
    const e = easeInOut(t);
    camera.position.lerpVectors(p0, pos, e);
    controls.target.lerpVectors(t0, target, e);
  }, () => { saveCamera(); syncAngleSelect(); });
}
function resetCamera(top) { const d = defaultCamera(top); flyTo(d.pos, d.target); }
function dolly(factor) {
  const offset = camera.position.clone().sub(controls.target);
  const len = clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
  offset.setLength(len);
  flyTo(controls.target.clone().add(offset), controls.target.clone(), 260);
}
// Orientation de la vue : 0° = vue de départ, puis dans le sens des
// aiguilles d'une montre vu du dessus, par pas de 45° dans la liste.
let angleSelect = null;
function viewAngle() {
  const offset = camera.position.clone().sub(controls.target);
  const azimuth = (turnAnim ? turnAnim.goal : Math.atan2(offset.x, offset.z)) * 180 / Math.PI;
  return ((-azimuth % 360) + 360) % 360;
}
function rotateViewTo(degrees) {
  let delta = (viewAngle() - degrees) % 360;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  if (Math.abs(delta) > 0.01) turnCamera(delta);
}
// La liste suit la vue : angle affiché si la vue tombe sur un cran de 45°,
// sinon « Vue libre » (après une rotation à la souris).
function syncAngleSelect() {
  if (!angleSelect || turnAnim) return;
  const a = viewAngle();
  const nearest = Math.round(a / 45) * 45 % 360;
  const diff = ((a - nearest + 540) % 360) - 180;   // écart signé, dans [-180, 180[
  angleSelect.value = Math.abs(diff) < 3 ? String(nearest) : "";
}
// Rotation autour du centre de la vue (en degrés ; positif : vers la gauche).
// Plusieurs clics rapides s'additionnent au lieu de se gêner.
let turnAnim = null;
function turnCamera(degrees) {
  const t = controls.target.clone();
  const offset = camera.position.clone().sub(t);
  const start = Math.atan2(offset.x, offset.z);
  const radius = Math.hypot(offset.x, offset.z), y = offset.y;
  const goal = (turnAnim ? turnAnim.goal : start) + degrees * Math.PI / 180;
  const anim = { goal };
  turnAnim = anim;
  const ms = Math.min(900, 350 + Math.abs(goal - start) * 180);
  tween(ms, k => {
    if (turnAnim !== anim) return;
    const a = start + (goal - start) * easeInOut(k);
    camera.position.set(t.x + radius * Math.sin(a), t.y + y, t.z + radius * Math.cos(a));
  }, () => { if (turnAnim === anim) { turnAnim = null; saveCamera(); invalidate(); syncAngleSelect(); } });
}

// ------------------------------------------------------------
// PLATEAU : CASES ET DÉCORS
// ------------------------------------------------------------
function terrainKind(terrain, resource) { return resource ? resource[0] : (terrain || "plain"); }

function buildBoard(a) {
  const signature = JSON.stringify([a.cells.length, a.terrain, a.resources]);
  if (signature === boardSignature) return;
  boardSignature = signature;
  clearGroup(boardGroup); clearGroup(propsGroup);
  tiles = []; tileTop.clear(); topMaterials.length = 0;

  const K = 1 / BG.radius;
  const imgX0 = -BG.a1x * K, imgZ0 = -BG.a1y * K;
  const imgW = BG.width * K, imgH = BG.height * K;
  boardCenter = new THREE.Vector3(imgX0 + imgW / 2, 0, imgZ0 + imgH / 2);

  // Table, socle du plateau, cadre en bois et image hors des cases (mer,
  // sable) au niveau des cases : le bord du plateau est net, sans marche.
  const table = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), new THREE.MeshStandardMaterial({ color: "#2b1f14", roughness: 0.95 }));
  table.rotation.x = -Math.PI / 2; table.position.set(boardCenter.x, -0.45, boardCenter.z);
  table.receiveShadow = true;
  boardGroup.add(table);
  buildFrame(imgW, imgH);
  const underMat = new THREE.MeshStandardMaterial({ color: "#1b3550", roughness: 0.9 });
  topMaterials.push(underMat);
  const under = new THREE.Mesh(new THREE.PlaneGeometry(imgW, imgH), underMat);
  under.rotation.x = -Math.PI / 2; under.position.set(boardCenter.x, BOARD_Y - 0.004, boardCenter.z);
  under.receiveShadow = true;
  boardGroup.add(under);

  // Dessus des cases : texture de l'image, ou couleur du terrain sans image.
  // (En attendant l'image, ou sans elle : couleur du terrain.)
  const sideMats = {}, topColorMats = {};
  for (const [kind, [top, side]] of Object.entries(TERRAIN_COLORS)) {
    sideMats[kind] = new THREE.MeshStandardMaterial({ color: side, roughness: 0.85 });
    topColorMats[kind] = new THREE.MeshStandardMaterial({ color: top, roughness: 0.82 });
    topMaterials.push(topColorMats[kind]);
  }
  refreshBoardTexture(a);
  applyBoardTexture();

  const props = { pines: [], oaks: [], bushes: [], ingots: [], flasks: [] };
  const merged = {};
  const dummy = new THREE.Object3D();
  for (const [q, r] of a.cells) {
    const k = keyOf(q, r);
    const terrain = a.terrain[k] || "plain";
    const resource = a.resources[k];
    const kind = terrainKind(terrain, resource);
    const h = HEIGHTS[kind] ?? HEIGHTS.plain;
    const { x, z } = cellXZ(q, r);
    tileTop.set(k, h);
    const geo = new THREE.CylinderGeometry(TILE_R, TILE_R, h, 6, 1);
    geo.rotateY(Math.PI / 2);
    geo.translate(0, h / 2, 0);
    // UV du dessus : la case montre exactement son morceau de l'image.
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      if (nor.getY(i) > 0.9) {
        const wx = x + pos.getX(i), wz = z + pos.getZ(i);
        uv.setXY(i, (BG.a1x + wx * BG.radius) / BG.width, 1 - (BG.a1y + wz * BG.radius) / BG.height);
      }
    }
    // Fusion par terrain (une poignée d'appels de dessin au lieu de 1 200).
    const bucket = merged[kind] || (merged[kind] = { pos: [], nor: [], uv: [], side: [], top: [], count: 0 });
    for (let i = 0; i < pos.count; i++) {
      bucket.pos.push(pos.getX(i) + x, pos.getY(i), pos.getZ(i) + z);
      bucket.nor.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      bucket.uv.push(uv.getX(i), uv.getY(i));
    }
    const index = geo.index.array;
    for (const group of geo.groups) {
      const target = group.materialIndex === 1 ? bucket.top : bucket.side;
      for (let i = group.start; i < group.start + group.count; i++) target.push(index[i] + bucket.count);
    }
    bucket.count += pos.count;
    geo.dispose();

    // Décors 3D.
    if (kind === "forest") forestTrees(props, q, r, x, z, h);
    else if (resource && resource[1] > 0) (resource[0] === "gold" ? props.ingots : props.flasks).push([x, h, z, resource[1], q, r]);
  }

  for (const [kind, b] of Object.entries(merged)) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(b.nor, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
    geo.setIndex(b.side.concat(b.top));
    geo.addGroup(0, b.side.length, 0);
    geo.addGroup(b.side.length, b.top.length, 1);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, [sideMats[kind], topColorMats[kind]]);
    mesh.receiveShadow = true;
    mesh.castShadow = kind === "mountain";
    mesh.userData.tiles = true;
    boardGroup.add(mesh);
    tiles.push(mesh);
  }

  // Décors en instances : une liste de [x, y, z, échelle, rotation, teinte].
  const tint = new THREE.Color();
  const instanced = (geo, mat, list, castShadow = true, colors = null) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((t, i) => {
      dummy.position.set(t[0], t[1], t[2]);
      dummy.rotation.set(0, t[4] || 0, 0);
      dummy.scale.setScalar(t[3]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (colors) mesh.setColorAt(i, tint.copy(colors[0]).lerp(colors[1], t[5] || 0));
    });
    mesh.castShadow = castShadow; mesh.receiveShadow = true;
    propsGroup.add(mesh);
  };
  const leafMat = () => new THREE.MeshStandardMaterial({ color: "#ffffff", flatShading: true, roughness: 0.9 });
  const trunkMat = new THREE.MeshStandardMaterial({ color: "#4e3219", roughness: 0.95 });
  const pineDark = [new THREE.Color("#1f4d25"), new THREE.Color("#3d7a3a")];
  const oakGreen = [new THREE.Color("#2f6a2c"), new THREE.Color("#6a9a3a")];
  // Sapins : tronc et trois étages de feuillage.
  instanced(new THREE.CylinderGeometry(0.018, 0.028, 0.16, 5).translate(0, 0.08, 0), trunkMat, props.pines);
  instanced(new THREE.ConeGeometry(0.16, 0.26, 7).translate(0, 0.2, 0), leafMat(), props.pines, true, pineDark);
  instanced(new THREE.ConeGeometry(0.125, 0.22, 7).translate(0, 0.33, 0), leafMat(), props.pines, true, pineDark);
  instanced(new THREE.ConeGeometry(0.085, 0.18, 7).translate(0, 0.45, 0), leafMat(), props.pines, true, pineDark);
  // Feuillus : tronc et houppier en boules facettées.
  instanced(new THREE.CylinderGeometry(0.022, 0.032, 0.2, 5).translate(0, 0.1, 0), trunkMat, props.oaks);
  const crown = mergeGeos([
    new THREE.IcosahedronGeometry(0.15, 0).translate(0, 0.3, 0),
    new THREE.IcosahedronGeometry(0.11, 0).translate(0.08, 0.24, 0.05),
    new THREE.IcosahedronGeometry(0.1, 0).translate(-0.07, 0.26, -0.06),
  ]);
  instanced(crown, leafMat(), props.oaks, true, oakGreen);
  // Sous-bois : buissons bas.
  instanced(new THREE.IcosahedronGeometry(0.07, 0).scale(1, 0.7, 1).translate(0, 0.04, 0), leafMat(), props.bushes, false, [new THREE.Color("#244d22"), new THREE.Color("#4f7d2e")]);
  buildResources(props, instanced);
  buildMountains(a);

}

// ------------------------------------------------------------
// FORÊTS : une futaie serrée de sapins et de feuillus, sur une grille
// commune à tout le plateau (les forêts voisines se rejoignent sans
// lisière), avec une petite clairière au centre pour la pièce.
// ------------------------------------------------------------
const FOREST_STEP = 0.19;
function insideHex(ox, oz, margin) {
  for (const [nx, nz] of HEX_NORMALS) if (Math.abs(ox * nx + oz * nz) > INRADIUS - margin) return false;
  return true;
}
function forestTrees(props, q, r, x, z, h) {
  const i0 = Math.floor((x - 1) / FOREST_STEP), i1 = Math.ceil((x + 1) / FOREST_STEP);
  const j0 = Math.floor((z - 1) / FOREST_STEP), j1 = Math.ceil((z + 1) / FOREST_STEP);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      // Point de grille décalé au hasard (rangées en quinconce).
      const px = (i + (j & 1) * 0.5 + (hash2(i, j) - 0.5) * 0.8) * FOREST_STEP;
      const pz = (j + (hash2(j + 911, i) - 0.5) * 0.8) * FOREST_STEP;
      const ox = px - x, oz = pz - z;
      if (!insideHex(ox, oz, 0.03)) continue;
      const d = Math.hypot(ox, oz);
      if (d < 0.3) continue;                       // clairière de la pièce
      const rot = hash2(i * 3 + 1, j * 5 + 2) * Math.PI * 2;
      const shade = hash2(i + 77, j - 31);
      const pick = hash2(i - 13, j + 57);
      // Les arbres grandissent vers la lisière de la case.
      const grow = 0.55 + 0.5 * smooth01(0.3, 0.75, d);
      const s = grow * (0.8 + hash2(i + 5, j + 3) * 0.45);
      if (pick < 0.18 && d < 0.6) props.bushes.push([px, h, pz, 0.8 + shade * 0.6, rot, shade]);
      else if (pick < 0.62) props.pines.push([px, h, pz, s, rot, shade]);
      else props.oaks.push([px, h, pz, s * 0.95, rot, shade]);
      // Buissons entre les troncs.
      if (hash2(i + 401, j + 17) > 0.55) {
        const bx = px + (hash2(i, j + 3) - 0.5) * FOREST_STEP, bz = pz + (hash2(i + 3, j) - 0.5) * FOREST_STEP;
        if (insideHex(bx - x, bz - z, 0.02) && Math.hypot(bx - x, bz - z) > 0.28) props.bushes.push([bx, h, bz, 0.6 + shade * 0.5, rot, 1 - shade]);
      }
    }
  }
}

// Fusion de géométries non indexées (position et normale).
function mergeGeos(geos) {
  const pos = [], nor = [];
  for (const g of geos) {
    const src = g.index ? g.toNonIndexed() : g;
    pos.push(...src.attributes.position.array); nor.push(...src.attributes.normal.array);
    if (src !== g) src.dispose();
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  return geo;
}

// ------------------------------------------------------------
// RESSOURCES : lingots d'or empilés et fioles de mana orange, une par
// unité de ressource (Or x3 = 3 lingots), au bas de la case comme en 2D.
// ------------------------------------------------------------
function buildResources(props, instanced) {
  const env = modelEnvironment();
  // Lingots : pyramide (rangée du bas la plus longue), un peu de désordre.
  const ingots = [];
  for (const [x, h, z, n, q, r] of props.ingots) {
    const base = Math.max(1, Math.ceil((Math.sqrt(8 * n + 1) - 1) / 2));
    let left = n, level = 0;
    while (left > 0 && base - level > 0) {
      const count = Math.min(left, base - level);
      for (let i = 0; i < count; i++) {
        const k = ingots.length;
        ingots.push([
          x + (i - (count - 1) / 2) * 0.37 + (rand(q, r, 90 + k) - 0.5) * 0.03,
          h + level * 0.14, z + 0.45 + (rand(q, r, 110 + k) - 0.5) * 0.03,
          1, (rand(q, r, 130 + k) - 0.5) * 0.14,
        ]);
      }
      left -= count; level++;
    }
  }
  if (ingots.length) {
    const geo = new THREE.BoxGeometry(0.35, 0.14, 0.17).translate(0, 0.07, 0);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 0.1) p.setXYZ(i, p.getX(i) * 0.8, p.getY(i), p.getZ(i) * 0.68);
    geo.computeVertexNormals();
    const gold = new THREE.MeshStandardMaterial({ color: "#e0a526", metalness: 0.9, roughness: 0.32, emissive: "#3a2200", emissiveIntensity: 0.3, flatShading: true });
    if (env) { gold.envMap = env; gold.envMapIntensity = 0.9; }
    instanced(geo, gold, ingots);
  }
  // Fioles : panse ronde au liquide orange lumineux, col clair, bouchon.
  const flasks = [];
  for (const [x, h, z, n, q, r] of props.flasks) {
    const perRow = 3;
    for (let k = 0; k < n; k++) {
      const row = Math.floor(k / perRow), inRow = Math.min(perRow, n - row * perRow);
      const col = k % perRow;
      flasks.push([
        x + (col - (inRow - 1) / 2) * 0.37 + row * 0.18,
        h, z + 0.45 - row * 0.36 + (rand(q, r, 150 + k) - 0.5) * 0.03,
        2.35 + rand(q, r, 170 + k) * 0.2, 0,   // reflet tourné vers le joueur
      ]);
    }
  }
  if (flasks.length) {
    const liquid = new THREE.MeshStandardMaterial({ color: "#d94e00", emissive: "#a82800", emissiveIntensity: 0.4, roughness: 0.35, metalness: 0.0 });
    const glass = new THREE.MeshStandardMaterial({ color: "#fbe3cf", roughness: 0.2, metalness: 0.0, transparent: true, opacity: 0.85 });
    const shell = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.05, metalness: 0.0, transparent: true, opacity: 0.12, depthWrite: false });
    const cork = new THREE.MeshStandardMaterial({ color: "#8b5a2b", roughness: 0.9 });
    const shine = new THREE.MeshBasicMaterial({ color: "#fff4d6" });
    if (env) { glass.envMap = env; shell.envMap = env; shell.envMapIntensity = 0.8; }
    instanced(new THREE.SphereGeometry(0.062, 18, 14).translate(0, 0.066, 0), liquid, flasks);
    instanced(new THREE.SphereGeometry(0.07, 18, 14).translate(0, 0.072, 0), shell, flasks, false);
    instanced(new THREE.CylinderGeometry(0.026, 0.03, 0.07, 12).translate(0, 0.165, 0), glass, flasks);
    instanced(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 14).translate(0, 0.2, 0), glass, flasks);
    instanced(new THREE.CylinderGeometry(0.03, 0.026, 0.035, 10).translate(0, 0.222, 0), cork, flasks);
    // Reflet sur la panse et bulles, comme sur la fiole 2D.
    instanced(new THREE.SphereGeometry(0.016, 8, 6).scale(0.7, 1.3, 0.5).translate(-0.035, 0.1, 0.058), shine, flasks, false);
    instanced(new THREE.SphereGeometry(0.008, 6, 5).translate(0.03, 0.05, 0.06), shine, flasks, false);
  }
}

// ------------------------------------------------------------
// CADRE EN BOIS
// ------------------------------------------------------------
function woodTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#6a4426";
  ctx.fillRect(0, 0, 512, 64);
  for (let i = 0; i < 70; i++) {
    const y = rand(i, 3, 1) * 64, w = 0.6 + rand(i, 5, 2) * 2.2;
    ctx.strokeStyle = rand(i, 7, 3) > 0.5 ? "rgba(40,22,10,0.35)" : "rgba(150,105,60,0.25)";
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= 512; x += 32) ctx.lineTo(x, y + Math.sin(x / 60 + i) * 2.5 * rand(i, 9, 4));
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildFrame(imgW, imgH) {
  const cx = boardCenter.x, cz = boardCenter.z;
  // Socle sous l'image : ses flancs ne se voient pas (le cadre les cache).
  const slab = new THREE.Mesh(new THREE.BoxGeometry(imgW, BOARD_Y + 0.44, imgH), new THREE.MeshStandardMaterial({ color: "#3b2716", roughness: 0.9 }));
  slab.position.set(cx, (BOARD_Y - 0.006 - 0.45) / 2 + 0.0, cz);
  slab.receiveShadow = true;
  boardGroup.add(slab);
  // Cadre : quatre baguettes de bois un peu plus hautes que le plateau,
  // avec un liseré doré côté cases.
  const W = 0.75, top = BOARD_Y + 0.16, bottom = -0.45, H = top - bottom;
  const wood = woodTexture();
  const woodMat = (len) => {
    const t = wood.clone(); t.needsUpdate = true; t.repeat.set(Math.max(1, len / 6), 1);
    return new THREE.MeshStandardMaterial({ color: "#ffffff", map: t, roughness: 0.62, metalness: 0.05 });
  };
  const trimMat = new THREE.MeshStandardMaterial({ color: "#c9a14a", roughness: 0.35, metalness: 0.75 });
  const bars = [
    [imgW + 2 * W, W, cx, cz - imgH / 2 - W / 2],
    [imgW + 2 * W, W, cx, cz + imgH / 2 + W / 2],
    [W, imgH, cx - imgW / 2 - W / 2, cz],
    [W, imgH, cx + imgW / 2 + W / 2, cz],
  ];
  for (const [sx, sz, x, z] of bars) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(sx, H, sz), woodMat(Math.max(sx, sz)));
    if (sz > sx) bar.material.map.rotation = Math.PI / 2;
    bar.position.set(x, bottom + H / 2, z);
    bar.castShadow = true; bar.receiveShadow = true;
    boardGroup.add(bar);
  }
  // Liseré doré à l'intérieur du cadre.
  const t = 0.07, th = 0.05;
  const trims = [
    [imgW + 2 * t, t, cx, cz - imgH / 2 - t / 2 + 0.001],
    [imgW + 2 * t, t, cx, cz + imgH / 2 + t / 2 - 0.001],
    [t, imgH, cx - imgW / 2 - t / 2 + 0.001, cz],
    [t, imgH, cx + imgW / 2 + t / 2 - 0.001, cz],
  ];
  for (const [sx, sz, x, z] of trims) {
    const trim = new THREE.Mesh(new THREE.BoxGeometry(sx, th, sz), trimMat);
    trim.position.set(x, top + th / 2 - 0.02, z);
    boardGroup.add(trim);
  }
}

// ------------------------------------------------------------
// MONTAGNES : un relief modelé (crêtes, éboulis, neiges) posé sur les cases
// de montagne. Les cases voisines restent plates ; les montagnes voisines
// forment une seule chaîne, et le cœur de chaque case garde un replat pour
// la pièce qui s'y tient.
// ------------------------------------------------------------
const MOUNTAIN_AMP = 0.9;   // un tiers plus basses qu'avant (1,35)

// Texture de roche procédurale et répétable (pas de raccord visible) :
// grain, strates inclinées, fissures sombres et éclats clairs. Elle module
// la couleur de la roche, échantillonnée en triplanaire dans le shader.
let rockTex = null;
function rockTexture() {
  if (rockTex) return rockTex;
  const S = 512, P = 16;
  const noiseP = (x, y, p) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const h = (i, j) => hash2(((i % p) + p) % p, ((j % p) + p) % p);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      let n = 0, amp = 0.5, norm = 0;
      for (let o = 0, p = P / 4; o < 5; o++, p *= 2) { n += amp * noiseP(u * p + o * 3.1, v * p, p); norm += amp; amp *= 0.5; }
      n /= norm;
      // Strates : bandes légèrement ondulées.
      const strata = 0.5 + 0.5 * Math.sin((v * 22 + u * 4 + noiseP(u * 8, v * 8, 8) * 2.2) * Math.PI);
      // Fissures : creux étroits d'un bruit « ridged ».
      const cr = Math.abs(2 * noiseP(u * 12 + 7, v * 12, 12) - 1);
      const crack = 1 - smooth01(0, 0.06, cr);
      let l = 0.62 + (n - 0.5) * 0.75 + (strata - 0.5) * 0.14 - crack * 0.45;
      if (hash2(x * 7 + 1, y * 13 + 5) > 0.985) l += 0.18;   // éclats
      l = clamp(l, 0.12, 1.15);
      const i = 4 * (y * S + x);
      img.data[i] = clamp(255 * l * 1.03, 0, 255);
      img.data[i + 1] = clamp(255 * l, 0, 255);
      img.data[i + 2] = clamp(255 * l * 0.94, 0, 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rockTex = new THREE.CanvasTexture(canvas);
  rockTex.wrapS = rockTex.wrapT = THREE.RepeatWrapping;
  rockTex.anisotropy = 4;
  return rockTex;
}
const HEX_NORMALS = [30, 90, 150].map(d => [Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)]);
const INRADIUS = SQRT3 / 2;

function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function ridged(x, y) {
  let sum = 0, amp = 0.55, f = 1.5, norm = 0;
  for (let o = 0; o < 4; o++) {
    const n = 1 - Math.abs(2 * valueNoise(x * f + o * 17.3, y * f - o * 9.1) - 1);
    sum += amp * n * n; norm += amp;
    amp *= 0.5; f *= 2.1;
  }
  return sum / norm;
}
function smooth01(a, b, v) { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function axialRound(x, z) {
  const fq = (2 / 3) * x, fr = -x / 3 + (SQRT3 / 3) * z, fs = -fq - fr;
  let q = Math.round(fq), r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq), dr = Math.abs(r - fr), ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return [q, r];
}

// Sommets de chaque case de montagne : 2 ou 3 pics placés autour du replat
// central, de hauteurs différentes.
function mountainPeaks(q, r) {
  const c = cellXZ(q, r);
  const n = 2 + (rand(q, r, 40) > 0.45 ? 1 : 0);
  const start = rand(q, r, 41) * Math.PI * 2;
  const peaks = [];
  for (let i = 0; i < n; i++) {
    const ang = start + (i / n) * Math.PI * 2 + (rand(q, r, 42 + i) - 0.5) * 0.9;
    const d = 0.4 + rand(q, r, 50 + i) * 0.18;
    peaks.push({
      x: c.x + Math.cos(ang) * d, z: c.z + Math.sin(ang) * d,
      h: (i === 0 ? 1.0 : 0.62 + rand(q, r, 60 + i) * 0.3) * MOUNTAIN_AMP,
      w: 0.7 + rand(q, r, 70 + i) * 0.2,
    });
  }
  return peaks;
}
const peakCache = new Map();
function peaksOf(q, r) {
  const k = keyOf(q, r);
  if (!peakCache.has(k)) peakCache.set(k, mountainPeaks(q, r));
  return peakCache.get(k);
}

function mountainHeight(x, z, isMountain) {
  const [q0, r0] = axialRound(x, z);
  let toPlain = Infinity, toCenter = Infinity, peak = 0;
  for (let dq = -2; dq <= 2; dq++) {
    for (let dr = Math.max(-2, -dq - 2); dr <= Math.min(2, -dq + 2); dr++) {
      const q = q0 + dq, r = r0 + dr;
      const c = cellXZ(q, r);
      const ox = x - c.x, oz = z - c.z;
      if (isMountain(q, r)) {
        toCenter = Math.min(toCenter, Math.hypot(ox, oz));
        for (const p of peaksOf(q, r)) {
          // Profil de pic : flancs concaves, pointe aiguë, crêtes bruitées.
          const d = Math.hypot(x - p.x, z - p.z) / p.w;
          if (d < 1) peak = Math.max(peak, p.h * Math.pow(1 - d, 1.3));
        }
      } else {
        let d = 0;
        for (const [nx, nz] of HEX_NORMALS) d = Math.max(d, Math.abs(ox * nx + oz * nz));
        toPlain = Math.min(toPlain, Math.max(0, d - INRADIUS));
      }
    }
  }
  const mask = smooth01(0, 0.5, toPlain);
  if (mask <= 0) return 0;
  const crest = ridged(x * 1.4, z * 1.4);
  const scree = valueNoise(x * 9.3, z * 9.3) * 0.05;
  // Replat au cœur de la case (la pièce s'y pose).
  const heart = 0.18 + 0.82 * smooth01(0.2, 0.5, toCenter);
  const massif = 0.22 * MOUNTAIN_AMP * crest * heart;
  return mask * (Math.max(peak * (0.78 + 0.32 * crest), massif) * heart + scree);
}

function buildMountains(a) {
  const mountains = new Set(a.cells.filter(([q, r]) => terrainKind(a.terrain[keyOf(q, r)], a.resources[keyOf(q, r)]) === "mountain").map(([q, r]) => keyOf(q, r)));
  if (!mountains.size) return;
  const isMountain = (q, r) => mountains.has(keyOf(q, r));
  const N = 20;
  peakCache.clear();
  const positions = [], uvs = [], index = [];
  const ids = new Map();
  const vertex = (x, z) => {
    const key = `${Math.round(x * 1000)},${Math.round(z * 1000)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      ids.set(key, id);
      positions.push(x, BOARD_Y + 0.004 + mountainHeight(x, z, isMountain), z);
      uvs.push((BG.a1x + x * BG.radius) / BG.width, 1 - (BG.a1y + z * BG.radius) / BG.height);
    }
    return id;
  };
  for (const k of mountains) {
    const [q, r] = parseKey(k);
    const c = cellXZ(q, r);
    for (let s = 0; s < 6; s++) {
      const a0 = (s * Math.PI) / 3, a1 = ((s + 1) * Math.PI) / 3;
      const bx = Math.cos(a0), bz = Math.sin(a0), cx = Math.cos(a1), cz = Math.sin(a1);
      const grid = [];
      for (let i = 0; i <= N; i++) {
        grid.push([]);
        for (let j = 0; j <= N - i; j++) grid[i].push(vertex(c.x + (bx * i + cx * j) / N, c.z + (bz * i + cz * j) / N));
      }
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N - i; j++) {
          index.push(grid[i][j], grid[i][j + 1], grid[i + 1][j]);
          if (j < N - i - 1) index.push(grid[i + 1][j], grid[i][j + 1], grid[i + 1][j + 1]);
        }
      }
    }
    // Hauteur du replat central : la pièce posée sur la montagne s'y tient.
    tileTop.set(k, BOARD_Y + 0.004 + mountainHeight(c.x, c.z, isMountain));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  // Faces tournées vers le ciel.
  if (geo.attributes.normal.getY(0) < 0) {
    for (let i = 0; i < index.length; i += 3) { const t = index[i]; index[i] = index[i + 1]; index[i + 1] = t; }
    geo.setIndex(index);
    geo.computeVertexNormals();
  }
  // Couleur de la roche (et part de roche par rapport à l'image) par sommet :
  // le pied garde l'image du plateau, la roche monte, la neige coiffe les
  // sommets peu pentus.
  const nor = geo.attributes.normal;
  const rock = new Float32Array(positions.length / 3 * 4);
  const dark = new THREE.Color("#5a4d40"), light = new THREE.Color("#a3968a"), snow = new THREE.Color("#eef2f6"), moss = new THREE.Color("#5d6b3a");
  const col = new THREE.Color();
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[3 * i], h = positions[3 * i + 1] - BOARD_Y - 0.004, z = positions[3 * i + 2];
    const ny = nor.getY(i);
    const n = valueNoise(x * 5.1, z * 5.1), n2 = valueNoise(x * 13.7 + 5, z * 13.7);
    col.copy(dark).lerp(light, clamp(0.25 + 0.55 * n + 0.3 * (h / MOUNTAIN_AMP), 0, 1));
    col.lerp(moss, smooth01(0.75, 0.95, ny) * (1 - smooth01(0.1, 0.45, h)) * 0.6);
    const snowy = smooth01(0.45, 0.56, h / MOUNTAIN_AMP + (n2 - 0.5) * 0.16) * smooth01(0.15, 0.45, ny);
    col.lerp(snow, snowy);
    rock[4 * i] = col.r; rock[4 * i + 1] = col.g; rock[4 * i + 2] = col.b;
    rock[4 * i + 3] = smooth01(0.02, 0.2, h);
  }
  geo.setAttribute("aRock", new THREE.BufferAttribute(rock, 4));
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ color: TERRAIN_COLORS.mountain[0], roughness: 0.93, flatShading: true });
  const rockMap = rockTexture();
  mat.onBeforeCompile = sh => {
    sh.uniforms.uRockMap = { value: rockMap };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aRock;\nvarying vec4 vRock;\nvarying vec3 vRockPos;\nvarying vec3 vRockNor;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRock = aRock;\nvRockPos = position;\nvRockNor = normal;");
    // Roche en triplanaire : la texture suit la pente sans s'étirer sur
    // les flancs ; deux échelles mélangées évitent la répétition. La neige
    // (couleur très claire) n'en garde qu'un léger grain.
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uRockMap;\nvarying vec4 vRock;\nvarying vec3 vRockPos;\nvarying vec3 vRockNor;\n" +
        "vec3 rockTri(vec3 p, vec3 w) { return texture2D(uRockMap, p.zy).rgb * w.x + texture2D(uRockMap, p.xz).rgb * w.y + texture2D(uRockMap, p.xy).rgb * w.z; }")
      .replace("#include <map_fragment>", "#include <map_fragment>\n" +
        "vec3 rw = pow(abs(normalize(vRockNor)), vec3(4.0)); rw /= (rw.x + rw.y + rw.z);\n" +
        "vec3 rt = rockTri(vRockPos * 0.9, rw) * 0.6 + rockTri(vRockPos * 2.7 + 0.37, rw) * 0.4;\n" +
        "float snowy = smoothstep(0.78, 0.9, dot(vRock.rgb, vec3(0.333)));\n" +
        "vec3 rockCol = vRock.rgb * mix(rt * 1.45, mix(vec3(1.0), rt * 1.2, 0.25), snowy);\n" +
        "diffuseColor.rgb = mix(diffuseColor.rgb, rockCol, vRock.a);");
  };
  mat.customProgramCacheKey = () => "lw-mountain-rock";
  topMaterials.push(mat);
  if (boardTexture) { mat.map = boardTexture; mat.color.set("#ffffff"); }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData.tiles = true;
  boardGroup.add(mesh);
  tiles.push(mesh);
}

// ------------------------------------------------------------
// PIÈCES
// ------------------------------------------------------------
// Orientation fixe : le joueur du haut (siège 0) regarde vers le sud-est,
// celui du bas vers le nord-ouest (les modèles regardent vers +Z ; un
// modèle tourné autrement le précise avec « yaw »).
const FACE_TOP = Math.PI / 4;           // +X et +Z : sud-est
const FACE_BOTTOM = -3 * Math.PI / 4;   // nord-ouest
function facing(p, spec) {
  return (p.owner === 0 ? FACE_TOP : FACE_BOTTOM) + ((spec && spec.yaw) || 0);
}
// Bâtiments et bases : plein sud pour le joueur du haut, plein nord pour
// celui du bas.
const BUILDING_FACE_TOP = 0;            // +Z : sud
const BUILDING_FACE_BOTTOM = Math.PI;   // nord
function buildingFacing(p, spec) {
  return (p.owner === 0 ? BUILDING_FACE_TOP : BUILDING_FACE_BOTTOM) + ((spec && spec.yaw) || 0);
}
function makeToken(p, selected) {
  const colors = factionColors(p);
  const ring = selected ? "#facc15" : (p.dimmed ? "#9ca3af" : colors.fill);
  const group = new THREE.Group();
  group.userData.pieceId = p.id;
  const spec = modelSpec(p);
  const model = spec ? loadModel(spec) : null;
  const waiting = !!spec && !model && modelPending(spec);
  if ((model || waiting) && p.kind !== "unit") {
    // Bâtiment ou base en figurine, sur un large socle aux couleurs de la faction.
    const isBase = p.kind === "base" || p.hero;
    // Socle toujours à la couleur de la faction (même si le bâtiment a déjà
    // servi ce tour), assez large pour dépasser autour du bâtiment.
    // Socle carré pour les bâtiments et bases des factions, rond pour les
    // Vagabonds (et leurs héros).
    const square = !p.hero && p.faction !== VAGABONDS;
    const plate = new THREE.Mesh(square ? G.squarePedestal : G.pedestal, new THREE.MeshStandardMaterial({ color: colors.fill, roughness: 0.45, metalness: 0.25 }));
    plate.position.y = 0.02;
    plate.scale.set(1.45, 0.4, 1.45);
    if (square) plate.rotation.y = buildingFacing(p, null);
    group.userData.bigBase = true;
    plate.castShadow = true; plate.receiveShadow = true;
    group.add(plate);
    const k = model ? modelScale(spec) : spec.height;
    const hit = new THREE.Mesh(G.hitBox, HIT_MAT);
    hit.scale.set(1.7, k / MODEL_HEIGHT, 1.7);
    group.add(hit);
    if (model) {
      const fig = figurine(model, p);
      fig.scale.setScalar(k);
      fig.position.y = 0.06;
      fig.rotation.y = p.hero ? facing(p, spec) : buildingFacing(p, spec);
      group.add(fig);
      const floor = modelFloor(spec, k);
      if (floor) {
        floor.position.y = 0.06 + 0.005;
        floor.rotation.y = fig.rotation.y;
        group.add(floor);
      }
    }
    if (isBase) {
      // Mât et fanion aux couleurs de la faction, au bord de la case.
      const pole = new THREE.Mesh(G.pole, new THREE.MeshStandardMaterial({ color: "#d6c08a", metalness: 0.6, roughness: 0.3 }));
      pole.position.set(0.66, 0.31, -0.5);
      pole.castShadow = true;
      const flag = new THREE.Mesh(G.flag, new THREE.MeshStandardMaterial({ color: colors.fill, side: THREE.DoubleSide }));
      flag.position.set(0.665, 0.55, -0.5);
      flag.castShadow = true;
      group.add(pole, flag);
      group.userData.flag = flag;
    }
    const status = pieceStatus(p, true);
    const label = textSprite([
      { text: `${p.name} · ${pfNumber(p.pf)} PF`, color: "#ffffff", size: 15 },
    ].concat(status ? [{ text: status, color: "#fde68a", size: 12 }] : []), {
      bg: "rgba(12,18,28,0.82)", border: ring, height: status ? 0.5 : 0.28, anchorBottom: true, pad: 6,
    });
    label.position.y = 0.06 + k + 0.1;
    group.add(label);
  } else if (model || waiting) {
    const pedestal = new THREE.Mesh(G.pedestal, new THREE.MeshStandardMaterial({ color: p.dimmed ? "#9ca3af" : colors.fill, roughness: 0.45, metalness: 0.25 }));
    pedestal.position.y = 0.05;
    const ps = (spec && spec.pedestal) || PEDESTAL_SCALE;
    pedestal.scale.set(ps, 1, ps);   // socle réduit sous les figurines (plus large pour un duo)
    group.userData.smallBase = true;
    pedestal.castShadow = true; pedestal.receiveShadow = true;
    group.add(pedestal);
    // Zone de clic invisible autour de la figurine.
    const hit = new THREE.Mesh(G.hitBox, HIT_MAT);
    group.add(hit);
    // Modèle pas encore chargé : socle seul, la figurine arrive juste après
    // (plutôt qu'un médaillon plat qui serait aussitôt remplacé).
    const k = model ? modelScale(spec) : spec.height;
    if (model) {
      const fig = figurine(model, p);
      fig.scale.setScalar(k);
      fig.position.y = 0.1;
      fig.rotation.y = facing(p, spec);
      if (isSuper(p)) fig.add(superOutline(model));
      group.add(fig);
      group.userData.bob = fig;
    }
    if (p.pf !== null && p.pf !== undefined) {
      const status = pieceStatus(p, false);
      const label = textSprite([
        { text: `${p.name} · ${pfNumber(p.pf)} PF`, color: "#ffffff", size: 15 },
      ].concat(status ? [{ text: status, color: "#fde68a", size: 12 }] : []), {
        bg: "rgba(12,18,28,0.82)", border: ring, height: status ? 0.5 : 0.28, anchorBottom: true, pad: 6,
      });
      label.position.y = 0.1 + k + 0.08;
      group.add(label);
    }
  } else if (p.kind === "unit") {
    const pedestal = new THREE.Mesh(G.pedestal, new THREE.MeshStandardMaterial({ color: p.dimmed ? "#9ca3af" : colors.fill, roughness: 0.45, metalness: 0.25 }));
    pedestal.position.y = 0.05;
    pedestal.castShadow = true; pedestal.receiveShadow = true;
    group.add(pedestal);
    const stand = new THREE.Group();
    stand.position.y = 0.09;
    const face = new THREE.Group();
    face.position.y = 0.68;
    const rim = new THREE.Mesh(G.rim, new THREE.MeshStandardMaterial({ color: "#14181f", roughness: 0.5, metalness: 0.3 }));
    rim.castShadow = true;
    const opacity = p.invisible ? 0.6 : 1;
    const front = new THREE.Mesh(G.disc, new THREE.MeshBasicMaterial({ map: unitTexture(p, ring), transparent: opacity < 1, opacity }));
    front.position.z = 0.032;
    const back = new THREE.Mesh(G.disc, new THREE.MeshStandardMaterial({ color: colors.stroke, roughness: 0.6 }));
    back.rotation.y = Math.PI; back.position.z = -0.032;
    face.add(rim, front, back);
    stand.add(face);
    group.add(stand);
    group.userData.stand = stand;
  } else {
    const isBase = p.kind === "base" || p.hero;
    const h = isBase ? 0.55 : 0.38;
    const top = new THREE.MeshBasicMaterial({ map: buildingTopTexture(p, ring) });
    const sideTex = buildingSideTexture(p, ring);
    const side = new THREE.MeshStandardMaterial({ map: sideTex, roughness: 0.7 });
    const bottom = new THREE.MeshStandardMaterial({ color: "#0b0f14" });
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.92, h, 0.92), [side, side, top, bottom, side, side]);
    box.position.y = h / 2;
    box.castShadow = true; box.receiveShadow = true;
    group.add(box);
    if (isBase) {
      // Mât et fanion aux couleurs de la faction.
      const pole = new THREE.Mesh(G.pole, new THREE.MeshStandardMaterial({ color: "#d6c08a", metalness: 0.6, roughness: 0.3 }));
      pole.position.set(0.4, h + 0.25, -0.4);
      pole.castShadow = true;
      const flag = new THREE.Mesh(G.flag, new THREE.MeshStandardMaterial({ color: colors.fill, side: THREE.DoubleSide }));
      flag.position.set(0.405, h + 0.49, -0.4);
      flag.castShadow = true;
      group.add(pole, flag);
      group.userData.flag = flag;
    }
    const status = pieceStatus(p, true);
    const label = textSprite([
      { text: `${p.name} · ${pfNumber(p.pf)} PF`, color: "#ffffff", size: 15 },
    ].concat(status ? [{ text: status, color: "#fde68a", size: 12 }] : []), {
      bg: "rgba(12,18,28,0.82)", border: ring, height: status ? 0.5 : 0.28, anchorBottom: true, pad: 6,
    });
    label.position.y = h + 0.12;
    group.add(label);
  }
  // Manœuvres : pastille rouge (l'unité a déjà bougé ou agi ce tour) ou
  // verte (elle n'a pas encore bougé), posée au bord du socle.
  if (p.move_mark === "moved" || p.move_mark === "ready") {
    const color = p.move_mark === "moved" ? "#ef4444" : "#22c55e";
    const mark = new THREE.Group();
    const gem = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), new THREE.MeshBasicMaterial({ color }));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.03, 8, 28).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: "#111827" }));
    mark.add(gem, rim);
    const edge = group.userData.smallBase ? 0.3 : 0.36;
    mark.position.set(edge, 0.34, -edge);
    group.add(mark);
  }
  if (selected) {
    const sel = new THREE.Mesh(G.selRing, new THREE.MeshBasicMaterial({ color: "#facc15" }));
    sel.position.y = 0.03;
    if (group.userData.smallBase) sel.scale.set(PEDESTAL_SCALE + 0.1, 1, PEDESTAL_SCALE + 0.1);
    if (group.userData.bigBase) { sel.scale.set(1.2, 1, 1.2); sel.position.y = 0.06; }
    group.add(sel);
    group.userData.selected = true;
  }
  return group;
}

let anySelected = false;
function buildPieces() {
  for (const obj of pieceObjs.values()) { pieceLayer.remove(obj); disposeObject(obj); }
  pieceObjs.clear();
  const selectedIds = new Set([args.selected_id, ...(args.selected_ids || [])].filter(v => v !== null && v !== undefined));
  anySelected = selectedIds.size > 0;
  for (const piece of args.entities || []) {
    const obj = makeToken(piece, selectedIds.has(piece.id));
    obj.position.copy(world(piece.pos));
    obj.userData.cell = piece.pos;
    obj.visible = !hiddenPieces.has(piece.id);
    pieceLayer.add(obj);
    pieceObjs.set(piece.id, obj);
  }
}

// Médaillons : tournés vers la caméra, et légèrement couchés quand on
// regarde de haut (lisibles sous tous les angles).
const _v = new THREE.Vector3();
function orientBillboards(now) {
  const cam = camera.position;
  const visit = obj => {
    if (obj.userData.bob) obj.userData.bob.position.y = 0.1 + (obj.userData.selected ? 0.06 + 0.05 * Math.sin(now / 220) : 0);
    const stand = obj.userData.stand;
    if (!stand) return;
    obj.getWorldPosition(_v);
    const dx = cam.x - _v.x, dz = cam.z - _v.z;
    const yaw = Math.atan2(dx, dz);
    const elev = Math.atan2(cam.y - _v.y, Math.hypot(dx, dz));
    stand.rotation.set(-elev * 0.8, yaw, 0, "YXZ");
    stand.position.y = 0.09 + (obj.userData.selected ? 0.07 + 0.05 * Math.sin(now / 220) : 0);
  };
  pieceLayer.children.forEach(visit);
  fxLayer.children.forEach(visit);
}

// ------------------------------------------------------------
// SURBRILLANCES ET MARQUES
// ------------------------------------------------------------
const HL = {};
function hlMat(name, color, opacity) {
  if (!HL[name]) {
    HL[name] = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
    HL[name].userData.shared = true;
    HL[name].userData.base = opacity;
  }
  return HL[name];
}
function overlayAt(pos, geo, mat, lift = 0.012, order = 2) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(world(pos, lift));
  mesh.renderOrder = order;
  return mesh;
}
function parseKey(k) { return k.split(",").map(Number); }

function buildHighlights() {
  clearGroup(hlLayer);
  pulsing.length = 0;
  const destinations = args.destinations || {};
  const targets = args.targets || {};
  const placements = new Set(args.placements || []);
  for (const k of Object.keys(destinations)) {
    const pos = parseKey(k);
    if (placements.has(k)) continue;
    hlLayer.add(overlayAt(pos, G.hexFill, hlMat("reach", "#22c55e", 0.32)));
    hlLayer.add(overlayAt(pos, G.ringOuter, hlMat("reachRing", "#15803d", 0.95), 0.014));
  }
  for (const k of placements) {
    const pos = parseKey(k);
    hlLayer.add(overlayAt(pos, G.hexFill, hlMat("place", "#facc15", 0.38)));
    hlLayer.add(overlayAt(pos, G.ringOuter, hlMat("placeRing", "#a16207", 0.95), 0.014));
  }
  for (const k of args.attack_zone || []) {
    hlLayer.add(overlayAt(parseKey(k), G.ringInner, hlMat("zone", "#ea580c", 0.95), 0.016));
  }
  for (const k of Object.keys(targets)) {
    const pos = parseKey(k);
    hlLayer.add(overlayAt(pos, G.hexFill, hlMat("target", "#ef4444", 0.22)));
    hlLayer.add(overlayAt(pos, G.ringOuter, hlMat("targetRing", "#b91c1c", 1), 0.018));
  }
  if (HL.targetRing && Object.keys(targets).length) pulsing.push(HL.targetRing, HL.target);

  // Coûts de construction ou de recrutement sur les cases de placement.
  for (const [k, cost] of Object.entries(args.cell_costs || {})) {
    const pos = parseKey(k);
    if (cost.far) hlLayer.add(overlayAt(pos, G.hexFill, hlMat("far", "#f97316", 0.28), 0.013));
    const lines = [{ text: `${cost.gold} or`, color: cost.far ? "#ffffff" : "#facc15", size: 15 }]
      .concat(cost.mana ? [{ text: `+${cost.mana} mana`, color: cost.far ? "#ffffff" : "#facc15", size: 13 }] : []);
    const sprite = textSprite(lines, { bg: cost.far ? "#ea580c" : "rgba(28,25,23,0.85)", border: "#ffffff", height: 0.22 * lines.length + 0.06 });
    sprite.position.copy(world(pos, 0.35));
    sprite.position.z += 0.38;
    hlLayer.add(sprite);
  }

  // Marqueurs de récolte des héros vagabonds.
  const HERO_INITIALS = { "De Marbourg": "M", Sayn: "S", Wulfoad: "W", Campbell: "C", Aalongue: "A" };
  const markers = new Map();
  (args.entities || []).forEach(piece => {
    if (!piece.hero || !piece.marker) return;
    const k = keyOf(piece.marker[0], piece.marker[1]);
    if (!markers.has(k)) markers.set(k, []);
    markers.get(k).push(HERO_INITIALS[piece.name] || "H");
  });
  for (const [k, marks] of markers) {
    const sprite = textSprite([{ text: `◆ ${marks.join(" ")}`, color: "#1c1917", size: 13 }], { bg: "#f5f5f4", border: "#1c1917", height: 0.2 });
    sprite.position.copy(world(parseKey(k), 0.12));
    sprite.position.x -= 0.45; sprite.position.z += 0.45;
    hlLayer.add(sprite);
  }
}

function buildMarks() {
  clearGroup(marksLayer);
  // Morts du dernier tour : case rouge et croix.
  const deathSeen = loadJSON("lw_death_seen", {});
  let nextExpiry = Infinity;
  const seen = new Set();
  for (const death of (args.fx && args.fx.deaths) || []) {
    if (pendingSeqs.has(death.seq)) continue;
    const k = keyOf(death.pos[0], death.pos[1]);
    if (seen.has(k)) continue;
    seen.add(k);
    marksLayer.add(overlayAt(death.pos, G.hexFill, hlMat("death", "#ef4444", 0.25), 0.011));
    marksLayer.add(overlayAt(death.pos, G.ringOuter, hlMat("deathRing", "#dc2626", 0.95), 0.015));
    const cross = new THREE.Group();
    [Math.PI / 4, -Math.PI / 4].forEach(a => {
      const bar = new THREE.Mesh(G.bar, hlMat("cross", "#dc2626", 0.8));
      bar.rotation.y = a;
      cross.add(bar);
    });
    cross.position.copy(world(death.pos, 0.03));
    marksLayer.add(cross);
    if (death.name) {
      const id = `${fxGameId()}:${death.seq}`;
      if (!(id in deathSeen)) deathSeen[id] = Date.now();
      const left = DEATH_LABEL_MS - (Date.now() - deathSeen[id]);
      if (left > 0) {
        nextExpiry = Math.min(nextExpiry, left);
        const sprite = textSprite([{ text: `☠ ${death.name}`, color: "#ffffff", size: 14 }]
          .concat(death.killer ? [{ text: `par ${death.killer}`, color: "#ffffff", size: 12, weight: 700 }] : []),
        { bg: "rgba(127,29,29,0.92)", border: "#fecaca", height: death.killer ? 0.42 : 0.24, anchorBottom: true, depthTest: false, renderOrder: 8 });
        sprite.position.copy(world(death.pos, 1.15));
        marksLayer.add(sprite);
      }
    }
  }
  const recent = Object.entries(deathSeen).sort((a, b) => b[1] - a[1]).slice(0, 200);
  saveJSON("lw_death_seen", Object.fromEntries(recent));
  if (nextExpiry < Infinity) later(nextExpiry + 50, () => { if (args && running) buildMarks(); });

  // Ce que l'adversaire a produit : anneau vert (unité) ou orange (bâtiment).
  const newIds = new Set((args.ai_marks && args.ai_marks.new) || []);
  const fresh = [];
  (args.entities || []).forEach(p => { if (newIds.has(p.id)) fresh.push(p); });
  for (const ev of (args.fx && args.fx.events) || []) {
    if (pendingSeqs.has(ev.seq) || ev.mine) continue;
    for (const pos of ev.spawns || []) {
      const p = (args.entities || []).find(e => e.pos[0] === pos[0] && e.pos[1] === pos[1]);
      if (p && !newIds.has(p.id)) fresh.push(p);
    }
  }
  fresh.forEach(p => {
    const color = p.kind === "unit" && !p.hero ? "#22c55e" : "#f59e0b";
    marksLayer.add(overlayAt(p.pos, G.ringOuter, hlMat(`new${color}`, color, 1), 0.02));
    const sprite = textSprite([{ text: "NOUVEAU", color: "#1c1917", size: 12 }], { bg: color, border: "#1c1917", height: 0.18 });
    sprite.position.copy(world(p.pos, 0.08));
    sprite.position.z += 0.62;
    marksLayer.add(sprite);
  });

  // Déplacements de l'adversaire : flèches orange en arc.
  const moved = (args.ai_marks && args.ai_marks.moved) || {};
  const byId = new Map((args.entities || []).map(p => [String(p.id), p]));
  for (const [id, from] of Object.entries(moved)) {
    const piece = byId.get(id);
    if (!piece) continue;
    const a = world(from, 0.08), b = world(piece.pos, 0.08);
    if (a.distanceTo(b) < 0.1) continue;
    const dir = b.clone().sub(a);
    const len = dir.length();
    const end = a.clone().add(dir.clone().setLength(Math.max(0.1, len - 0.45)));
    const mid = a.clone().lerp(end, 0.5); mid.y += Math.min(1.6, 0.3 + len * 0.18);
    const curve = new THREE.QuadraticBezierCurve3(a, mid, end);
    const mat = hlMat("arrow", "#f97316", 0.92);
    marksLayer.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.045, 6, false), mat));
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.3, 10), mat);
    const tangent = curve.getTangent(1);
    head.position.copy(end);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
    marksLayer.add(head);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), mat);
    dot.position.copy(a);
    marksLayer.add(dot);
  }

  // Récolte : l'or et le mana récoltés au-dessus des bases.
  const harvest = args.fx && args.fx.harvest;
  if (harvest && harvest.items) {
    const hid = `harvest:${fxGameId()}:${harvest.id}`;
    const freshHarvest = !playedFx.has(hid);
    if (freshHarvest) rememberFx(hid);
    for (const item of harvest.items) {
      const lines = [];
      if (item.gold) lines.push({ text: `+${item.gold} or`, color: "#eab308", size: 17 });
      if (item.mana) lines.push({ text: `+${item.mana} mana`, color: "#f97316", size: 17 });
      if (!lines.length) continue;
      const sprite = textSprite(lines, { height: 0.32 * lines.length, anchorBottom: true, outline: true, outlineColor: "#1c1917", depthTest: false, renderOrder: 7 });
      const base = world(item.pos, 1.15);
      sprite.position.copy(base);
      marksLayer.add(sprite);
      if (freshHarvest) {
        sprite.material.opacity = 0;
        tween(900, t => { sprite.position.y = base.y - 0.5 * (1 - easeOut(t)); sprite.material.opacity = Math.min(1, t * 2); });
      }
    }
  }
}

// ------------------------------------------------------------
// INTERACTION
// ------------------------------------------------------------
let hovered = null;
let downAt = null;
function pickCell(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects([...pieceLayer.children, ...tiles], true);
  let pieceCell = null;
  for (const hit of hits) {
    if (hit.object.userData.tiles) {
      // Cases fusionnées : la case vient du point touché (arrondi hexagonal),
      // un peu enfoncé dans la face pour ne pas tomber sur la case voisine.
      const p = hit.point.clone();
      if (hit.face) p.addScaledVector(hit.face.normal, -0.02);
      const cell = cellAt(p.x, p.z);
      if (!cell) continue;
      // Une pièce haute (bâtiment, étiquette) masque une case libre surlignée
      // juste derrière elle : la case l'emporte, sauf si la pièce est une cible.
      if (pieceCell && !(freeHighlighted(cell) && !isTargetCell(pieceCell))) return pieceCell;
      return cell;
    }
    if (pieceCell) continue;
    let node = hit.object;
    while (node && !node.userData.cell) node = node.parent;
    if (node && node.visible !== false) pieceCell = node.userData.cell;
  }
  return pieceCell;
}
function freeHighlighted(cell) {
  const k = keyOf(cell[0], cell[1]);
  const listed = Object.prototype.hasOwnProperty.call(args.destinations || {}, k) || (args.placements || []).includes(k);
  if (!listed) return false;
  return !(args.entities || []).some(p => p.pos[0] === cell[0] && p.pos[1] === cell[1] && !hiddenPieces.has(p.id));
}
function isTargetCell(cell) {
  return Object.prototype.hasOwnProperty.call(args.targets || {}, keyOf(cell[0], cell[1]));
}
function cellAt(x, z) {
  const fq = (2 / 3) * x, fr = -x / 3 + (SQRT3 / 3) * z, fs = -fq - fr;
  let q = Math.round(fq), r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq), dr = Math.abs(r - fr), ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return tileTop.has(keyOf(q, r)) ? [q, r] : null;
}
function bindPointer() {
  const el = renderer.domElement;
  el.addEventListener("pointerdown", e => { downAt = { x: e.clientX, y: e.clientY, button: e.button }; });
  el.addEventListener("pointerup", e => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
    const button = downAt.button;
    downAt = null;
    if (moved > 6 || button !== 0) return;
    const cell = pickCell(e);
    if (cell) emitCellClick(cell[0], cell[1]);
  });
  el.addEventListener("pointermove", e => {
    if (downAt && e.buttons) return;
    const cell = pickCell(e);
    const k = cell ? keyOf(cell[0], cell[1]) : null;
    if (k === hovered) return;
    hovered = k;
    invalidate(false);
    if (!cell) { hoverRing.visible = false; setInfo("Clique sur une case ou une pièce."); el.style.cursor = ""; hideHoverCard(); return; }
    hoverRing.visible = true;
    hoverRing.position.copy(world(cell, 0.02));
    el.style.cursor = args && !args.readonly ? "pointer" : "";
    setInfo(describeCell(cell[0], cell[1]));
    showHoverCard(cell);
  });
  el.addEventListener("pointerleave", () => { hovered = null; invalidate(false); hoverRing.visible = false; setInfo("Clique sur une case ou une pièce."); hideHoverCard(); });
}
function describeCell(q, r) {
  const k = keyOf(q, r);
  const terrain = args.terrain[k] || "plain";
  const resource = args.resources[k];
  const details = [coord(q, r), TERRAIN_NAMES[terrainKind(terrain, resource)] || "Prairie"];
  if (resource) details.push(`${resource[0] === "gold" ? "Or" : "Mana"} x${resource[1]}`);
  const piece = (args.entities || []).find(p => p.pos[0] === q && p.pos[1] === r);
  if (piece) details.push(piece.name);
  const destinations = args.destinations || {};
  if (Object.prototype.hasOwnProperty.call(destinations, k) && (piece || args.attack_zone !== undefined)) {
    const cost = destinations[k];
    details.push(cost > 0 ? `Déplacement : ${cost} point(s)` : "Placement possible");
  }
  if ((args.attack_zone || []).includes(k)) details.push("Dans la portée d’attaque");
  const targets = args.targets || {};
  if (Object.prototype.hasOwnProperty.call(targets, k)) details.push(targets[k].spell ? "Cible de sort possible" : "Cible attaquable");
  return details.join(" — ");
}

function unlockBoard() {
  locked = false; lockedAt = 0;
  if (unlockTimer) { clearTimeout(unlockTimer); unlockTimer = null; }
  host.classList.remove("locked");
  setInfo("Clique sur une case ou une pièce.");
}
function emitCellClick(q, r) {
  if (!args || args.readonly) return;
  if (performance.now() < announceUntil) return;
  if (locked && Date.now() - lockedAt < UNLOCK_AFTER_MS) return;
  locked = true; lockedAt = Date.now();
  if (unlockTimer) clearTimeout(unlockTimer);
  unlockTimer = setTimeout(unlockBoard, UNLOCK_AFTER_MS);
  host.classList.add("locked");
  setInfo("Traitement de l'action...");
  const eventId = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  shared.send("streamlit:setComponentValue", { dataType: "json", value: { type: "cell_click", pos: [q, r], event_id: eventId } });
}

// ------------------------------------------------------------
// ANIMATIONS DU JOURNAL DE BORD (mêmes règles que la 2D)
// ------------------------------------------------------------
let playedFx = new Set(loadJSON("lw_played_fx", []));
let animatedMoves = new Set(loadJSON("lw_animated_moves", []));
const fxQueue = [];
let fxBusy = false;
let walking = 0;
let announceUntil = 0;
let pendingAnnounce = null;
const hiddenPieces = new Map();
const pendingSeqs = new Set();
const preGhosts = new Map();
const actorGhosts = new Map();

function fxGameId() { return args && args.fx ? args.fx.game || "" : ""; }
function rememberFx(id) { playedFx.add(id); saveJSON("lw_played_fx", [...playedFx].slice(-200)); }

function hidePiece(id) {
  hiddenPieces.set(id, (hiddenPieces.get(id) || 0) + 1);
  const obj = pieceObjs.get(id);
  if (obj) obj.visible = false;
}
function showPiece(id) {
  const left = (hiddenPieces.get(id) || 1) - 1;
  if (left > 0) { hiddenPieces.set(id, left); return; }
  hiddenPieces.delete(id);
  const obj = pieceObjs.get(id);
  if (obj) obj.visible = true;
}
// Siège (0 = joueur du haut, 1 = joueur du bas) d'une pièce animée : il
// fixe son orientation (sud-est / nord-ouest), comme à l'arrêt.
function seatOf(id, faction) {
  const ents = args.entities || [];
  const own = id != null ? ents.find(p => p.id === id) : null;
  if (own && (own.owner === 0 || own.owner === 1)) return own.owner;
  const same = ents.find(p => p.faction === faction && (p.owner === 0 || p.owner === 1));
  return same ? same.owner : 0;
}
function ghostToken(name, faction, pos, id) {
  const node = makeToken({ id: "ghost", name: name || "", faction, owner: seatOf(id, faction), kind: "unit", pf: null }, false);
  node.position.copy(world(pos));
  fxLayer.add(node);
  return node;
}
function removeNode(node) { if (node.parent) node.parent.remove(node); disposeObject(node); }
function fadeNode(node, ms, done) {
  const mats = [];
  node.traverse(n => { if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach(m => { m.transparent = true; mats.push([m, m.opacity]); }); });
  tween(ms, t => mats.forEach(([m, o]) => { m.opacity = o * (1 - t); }), () => { removeNode(node); if (done) done(); });
}
function takeGhost(actor, start) {
  let node = actorGhosts.get(actor.id);
  if (!node) { node = ghostToken(actor.name || "", actor.faction, start, actor.id); actorGhosts.set(actor.id, node); }
  return node;
}
function releaseGhost(actorId, node) {
  const again = fxQueue.some(ev => eventActorIds(ev).includes(actorId));
  if (again) { showPiece(actorId); return; }
  actorGhosts.delete(actorId);
  const alive = (args.entities || []).some(p => p.id === actorId);
  const killer = alive ? null : fxQueue.find(ev => (ev.hits || []).some(h => h.id === actorId && h.destroyed));
  if (killer) {
    const hit = killer.hits.find(h => h.id === actorId && h.destroyed);
    node.userData.pos = hit.pos;
    preGhosts.set(killer.seq, (preGhosts.get(killer.seq) || []).concat([node]));
  } else if (alive) {
    removeNode(node);
  } else {
    fadeNode(node, 500);
  }
  showPiece(actorId);
}
function actorStarts(ev) {
  const starts = [];
  (ev.shots || []).forEach(s => { if (s.kind === "melee" && s.actor) starts.push({ actor: s.actor, pos: (s.route && s.route[0]) || s.from }); });
  (ev.moves || []).forEach(m => { if (m.actor && m.route && m.route.length > 1) starts.push({ actor: m.actor, pos: m.route[0] }); });
  return starts;
}
function eventActorIds(ev) {
  const ids = [];
  (ev.shots || []).forEach(s => { if (s.kind === "melee" && s.actor) ids.push(s.actor.id); });
  (ev.moves || []).forEach(m => { if (m.actor && m.route && m.route.length > 1) ids.push(m.actor.id); });
  return ids;
}
// Le pion avance de case en case, par petits bonds.
function walkNode(node, route, done) {
  const points = route.map(p => world(p));
  if (points.length < 2) { if (points[0]) node.position.copy(points[0]); done(); return; }
  walking += 1;
  tween((points.length - 1) * STEP_MS, t => {
    const pos = t * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(pos));
    const f = pos - i;
    const e = easeInOut(f);
    node.position.lerpVectors(points[i], points[i + 1], e);
    node.position.y += Math.sin(Math.PI * f) * 0.28;
  }, () => { walking -= 1; node.position.copy(points[points.length - 1]); done(); maybeAnnounce(); });
}

// --- Effets -------------------------------------------------
function puffs(center, opt = {}) {
  const count = opt.count || 12;
  const colors = opt.colors || ["#a8a29e", "#d6d3d1", "#92400e", "#78716c"];
  const scale = opt.scale || 1;
  for (let i = 0; i < count; i++) {
    const mat = new THREE.SpriteMaterial({ map: getPuffTexture(), color: colors[i % colors.length], transparent: true, depthWrite: false, opacity: 0.9 });
    mat.map.userData.cached = true;
    const s = new THREE.Sprite(mat);
    const ang = (i / count) * Math.PI * 2 + Math.random() * 0.5;
    const dist = (0.35 + Math.random() * 0.45) * scale;
    const rise = (opt.rise ?? 0.35) * (0.6 + Math.random() * 0.8);
    s.position.copy(center);
    s.renderOrder = 6;
    fxLayer.add(s);
    tween(700 + Math.random() * 350, t => {
      const e = easeOut(t);
      s.position.set(center.x + Math.cos(ang) * dist * e, center.y + rise * e, center.z + Math.sin(ang) * dist * e);
      const size = (0.18 + 0.4 * e) * scale;
      s.scale.set(size, size, 1);
      mat.opacity = 0.9 * (1 - t);
    }, () => removeNode(s));
  }
}
function rings(center, color, count = 3, maxR = 1.1, ms = 700) {
  for (let i = 0; i < count; i++) {
    later(i * 120, () => {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 6, 40).rotateX(Math.PI / 2), mat);
      ring.position.copy(center);
      fxLayer.add(ring);
      tween(ms, t => { const r = 0.1 + maxR * easeOut(t); ring.scale.set(r, 1, r); mat.opacity = 0.9 * (1 - t); }, () => removeNode(ring));
    });
  }
}
function flashHex(pos, color) {
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });
  const mesh = overlayAt(pos, G.hexFill, mat, 0.03, 4);
  fxLayer.add(mesh);
  tween(600, t => { mat.opacity = 0.6 * (1 - t); }, () => removeNode(mesh));
}
function sparkles(center, color, count = 10, rise = 1) { puffs(center, { count, colors: [color, "#ffffff"], scale: 0.6, rise }); }
function beam(center, color) {
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 4, 20, 1, true), mat);
  mesh.position.copy(center); mesh.position.y += 2;
  fxLayer.add(mesh);
  tween(1100, t => { mat.opacity = 0.55 * (1 - t); mesh.scale.set(1 - t * 0.6, 1, 1 - t * 0.6); }, () => removeNode(mesh));
}
function blast(center) {
  const mat = new THREE.MeshBasicMaterial({ color: "#fde047", transparent: true, opacity: 0.9 });
  const ball = new THREE.Mesh(G.puff, mat);
  ball.position.copy(center);
  fxLayer.add(ball);
  tween(650, t => { const s = 0.2 + 1.1 * easeOut(t); ball.scale.setScalar(s); mat.color.lerpColors(new THREE.Color("#fde047"), new THREE.Color("#ea580c"), t); mat.opacity = 0.9 * (1 - t); }, () => removeNode(ball));
}
function impact(kind, pos) {
  const c = world(pos, 0.3);
  if (kind === "melee") puffs(c, { scale: 1.3 });
  else if (kind === "arrow") puffs(c, { scale: 0.6, count: 8 });
  else if (kind === "rock") { puffs(c, { scale: 1.2, colors: ["#78716c", "#a8a29e", "#57534e", "#d6d3d1"] }); rings(world(pos, 0.05), "#57534e", 1, 0.9, 500); }
  else if (kind === "fireball" || kind === "fire") { rings(world(pos, 0.05), "#f97316", 2, 1, 600); puffs(c, { colors: ["#f97316", "#facc15", "#ef4444", "#78716c"], rise: 0.8 }); }
  else if (kind === "explosion") { flashHex(pos, "#fde047"); blast(c); rings(world(pos, 0.05), "#f59e0b", 3, 1.6, 700); puffs(c, { scale: 1.6, colors: ["#f97316", "#facc15", "#ef4444", "#44403c"], rise: 1 }); }
  else if (kind === "acid") puffs(c, { scale: 0.9, colors: ["#84cc16", "#a3e635", "#4d7c0f", "#d9f99d"] });
  else if (kind === "ice") { rings(world(pos, 0.05), "#38bdf8", 2, 0.8, 900); sparkles(c, "#0ea5e9", 10); }
  else if (kind === "arcane") { rings(world(pos, 0.05), "#a855f7", 2, 0.8, 900); sparkles(c, "#c084fc", 10); }
  else if (kind === "dark") { rings(world(pos, 0.05), "#6d28d9", 3, 0.8, 800); sparkles(c, "#4c1d95", 8); }
  else if (kind === "buff") { sparkles(c, "#eab308", 12, 1.3); rings(world(pos, 0.05), "#facc15", 1, 0.8, 700); }
  else if (kind === "summon") { beam(world(pos), "#e879f9"); rings(world(pos, 0.05), "#c026d3", 3, 1.1, 800); sparkles(c, "#f0abfc", 12, 1.6); }
  else if (kind === "mutation") { rings(world(pos, 0.05), "#16a34a", 3, 0.9, 700); sparkles(c, "#4ade80", 10); }
  else if (kind === "loot") sparkles(c, "#ca8a04", 10, 1.2);
  else puffs(c, { scale: 0.8 });
}
function projectile(kind, from, to, done) {
  const a = world(from, 0.55), b = world(to, 0.55);
  const len = a.distanceTo(b) || 1;
  const arc = ["rock", "fireball", "acid"].includes(kind);
  const height = arc ? Math.min(4, 0.9 + len * 0.3) : 0.15 + len * 0.05;
  const ms = arc ? 650 + len * 40 : 260 + len * 45;
  let node;
  if (kind === "arrow") {
    node = new THREE.Group();
    node.add(new THREE.Mesh(G.shaft, new THREE.MeshStandardMaterial({ color: "#3f2a14" })));
    node.add(new THREE.Mesh(G.tip, new THREE.MeshStandardMaterial({ color: "#1c1917", metalness: 0.6 })));
  } else if (kind === "rock") {
    node = new THREE.Mesh(G.rock, new THREE.MeshStandardMaterial({ color: "#78716c", flatShading: true }));
    node.scale.setScalar(1.6);
  } else {
    const color = kind === "acid" ? "#84cc16" : (kind === "fireball" || kind === "fire") ? "#f97316" : (FX_COLORS[kind] || "#a855f7");
    node = new THREE.Mesh(G.puff, new THREE.MeshBasicMaterial({ color }));
    node.scale.setScalar(0.13);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: getPuffTexture(), color, transparent: true, depthWrite: false, opacity: 0.8 }));
    glow.scale.set(5, 5, 1);
    node.add(glow);
  }
  node.castShadow = true;
  fxLayer.add(node);
  const prev = a.clone();
  let lastTrail = 0;
  tween(ms, t => {
    const p = a.clone().lerp(b, t);
    p.y += height * 4 * t * (1 - t);
    node.position.copy(p);
    if (kind === "arrow") { node.lookAt(p.clone().add(p.clone().sub(prev))); }
    else if (kind === "rock") { node.rotation.x = t * 9; node.rotation.z = t * 6; }
    prev.copy(p);
    if (kind !== "arrow" && kind !== "rock" && t - lastTrail > 0.05) {
      lastTrail = t;
      const color = kind === "acid" ? "#a3e635" : (kind === "fireball" || kind === "fire") ? "#fb923c" : (FX_COLORS[kind] || "#c084fc");
      puffs(p, { count: 1, colors: [color], scale: 0.35, rise: 0.05 });
    }
  }, () => { removeNode(node); if (done) done(); });
}
function flameStream(from, to, done) {
  const a = world(from, 0.55), b = world(to, 0.45);
  const count = 18;
  for (let i = 0; i < count; i++) {
    later(i * 28, () => {
      const mat = new THREE.SpriteMaterial({ map: getPuffTexture(), color: i % 2 ? "#f97316" : "#facc15", transparent: true, depthWrite: false });
      const s = new THREE.Sprite(mat);
      fxLayer.add(s);
      const jitter = new THREE.Vector3((Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.4);
      tween(420, t => {
        s.position.lerpVectors(a, b, t).addScaledVector(jitter, t);
        const size = 0.25 + 0.45 * t; s.scale.set(size, size, 1);
        mat.opacity = 0.95 * (1 - t * 0.7);
      }, () => removeNode(s));
    });
  }
  later(count * 28 + 380, done);
}
function shakeAt(pos) {
  const piece = (args.entities || []).find(p => p.pos[0] === pos[0] && p.pos[1] === pos[1]);
  const obj = piece && pieceObjs.get(piece.id);
  if (!obj) return;
  const base = world(piece.pos);
  tween(380, t => {
    const o = pieceObjs.get(piece.id);
    if (!o) return;
    o.position.copy(base);
    if (t < 1) o.position.x += Math.sin(t * Math.PI * 9) * 0.1 * (1 - t);
  });
}
function floatText(pos, segments, delay = 0) {
  later(delay, () => {
    const sprite = textSprite([{ segments, size: 22 }], { height: 0.42, depthTest: false, renderOrder: 9 });
    const base = world(pos, 1.0);
    sprite.position.copy(base);
    fxLayer.add(sprite);
    tween(1600, t => {
      sprite.position.y = base.y + 0.7 * easeOut(t);
      sprite.material.opacity = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
    }, () => removeNode(sprite));
  });
}
function hitLabel(hit) {
  if (hit.damage) return { text: `−${pfNumber(hit.damage)} PF`, color: pfColor(hit.by) };
  if (hit.heal) return { text: `+${pfNumber(hit.heal)} PF`, color: pfColor(hit.by) };
  if (hit.status) return { text: hit.status, color: "#0369a1" };
  return null;
}
function hitTexts(ev) {
  const hits = ev.hits || [];
  const dealt = hits.filter(h => h.damage && h.owner !== ev.owner).reduce((a, h) => a + h.damage, 0);
  const taken = hits.filter(h => h.damage && h.owner === ev.owner).reduce((a, h) => a + h.damage, 0);
  const riposte = hits.find(h => h.damage && h.owner === ev.owner);
  const combined = ev.kind === "melee" && dealt > 0 && taken > 0;
  const full = ev.dealt ? Number(ev.dealt) : dealt;
  const target = combined ? ((ev.shots && ev.shots[0] && ev.shots[0].to) || hits.find(h => h.owner !== ev.owner).pos) : null;
  const onTarget = pos => target && pos && pos[0] === target[0] && pos[1] === target[1];
  if (combined) {
    floatText(target, [
      { text: `−${pfNumber(full)} PF`, color: pfColor(ev.faction) },
      { text: "  |  ", color: "#111827" },
      { text: `−${pfNumber(taken)} PF`, color: pfColor(riposte.by) },
    ]);
  }
  const zone = ev.zone || [];
  const zoneCells = new Set(zone.map(z => keyOf(z.pos[0], z.pos[1])));
  zone.forEach((z, i) => {
    if (combined && onTarget(z.pos)) return;
    floatText(z.pos, [{ text: `−${pfNumber(z.damage)} PF`, color: pfColor(ev.faction) }], i * 120);
  });
  hits.forEach((hit, i) => {
    if (hit.damage) {
      const zoned = zoneCells.has(keyOf(hit.pos[0], hit.pos[1]));
      if (!zoned && (!combined || !onTarget(hit.pos))) {
        const label = hitLabel(hit);
        if (ev.dealt && hit.id === ev.target_id && hit.owner !== ev.owner) label.text = `−${pfNumber(Number(ev.dealt))} PF`;
        floatText(hit.pos, [label], i * 120);
      }
      shakeAt(hit.pos);
      if (hit.destroyed) flashHex(hit.pos, "#dc2626");
    } else {
      const label = hitLabel(hit);
      if (label) floatText(hit.pos, [label], i * 120);
    }
  });
}
function showBanner(ev) {
  const div = document.createElement("div");
  div.className = "lw3d-banner";
  div.style.borderColor = OWNER_INK[ev.faction] || "#dc2626";
  div.textContent = `${ev.n}. ${FX_ICONS[ev.kind] || "•"} ${ev.text}`.slice(0, 110);
  overlay.appendChild(div);
  return div;
}
function hideBanner(div) { div.style.opacity = "0"; setTimeout(() => div.remove(), 320); }

function playMelee(shot, done) {
  const route = (shot.route && shot.route.length >= 2) ? shot.route : [shot.from, shot.to];
  const approach = route.slice(0, -1);
  const actor = shot.actor || {};
  const ghost = takeGhost(actor, approach[0]);
  ghost.position.copy(world(approach[0]));
  walkNode(ghost, approach, () => {
    const strike = world(approach[approach.length - 1]);
    const target = world(shot.to);
    const hit = strike.clone().lerp(target, 0.45);
    tween(260, t => { ghost.position.lerpVectors(strike, hit, t); ghost.position.y += Math.sin(Math.PI * t) * 0.15; }, () => {
      puffs(strike.clone().lerp(target, 0.5).setY(target.y + 0.3), { scale: 1.1 });
      puffs(target.clone().setY(target.y + 0.3), { scale: 1.5 });
      done(ghost, hit);
    });
  });
}
function finishGhost(ghost, actor, from) {
  const piece = (args.entities || []).find(p => p.id === actor.id);
  if (!piece) { releaseGhost(actor.id, ghost); return; }
  const end = world(piece.pos);
  walking += 1;
  tween(from.distanceTo(end) > 0.05 ? 380 : 120, t => ghost.position.lerpVectors(from, end, t), () => {
    releaseGhost(actor.id, ghost);
    walking -= 1;
    maybeAnnounce();
  });
}
function playEvent(ev, done) {
  const shots = (ev.shots || []).filter(s => s.from && s.to);
  const moves = (ev.moves || []).filter(m => m.actor && m.route && m.route.length > 1);
  const auras = ev.auras || [];
  const hasHits = (ev.hits || []).length > 0;
  if (!shots.length && !auras.length && !hasHits && !moves.length) { done(); return; }
  const banner = showBanner(ev);
  if (moves.length && !shots.length) {
    let left = moves.length;
    moves.forEach(move => {
      const ghost = takeGhost(move.actor, move.route[0]);
      ghost.position.copy(world(move.route[0]));
      walkNode(ghost, move.route, () => {
        releaseGhost(move.actor.id, ghost);
        left -= 1;
        if (left === 0) {
          auras.forEach(a => impact(a.kind, a.pos));
          hitTexts(ev);
          later(hasHits ? 1300 : 350, () => { hideBanner(banner); done(); });
        }
      });
    });
    return;
  }
  let pending = shots.length || 1;
  let finished = false;
  function landed() {
    pending -= 1;
    if (pending > 0) return;
    (preGhosts.get(ev.seq) || []).forEach(node => { flashHex(node.userData.pos, "#dc2626"); fadeNode(node, 450); });
    preGhosts.delete(ev.seq);
    auras.forEach(a => impact(a.kind, a.pos));
    hitTexts(ev);
    if (!finished) { finished = true; later(1500, () => { hideBanner(banner); done(); }); }
  }
  if (!shots.length) { landed(); return; }
  shots.forEach((shot, i) => {
    const go = () => {
      if (shot.kind === "melee") {
        playMelee(shot, (ghost, from) => { landed(); later(700, () => finishGhost(ghost, shot.actor || {}, from)); });
      } else if (shot.kind === "explosion") {
        impact("explosion", shot.to); later(500, landed);
      } else if (shot.kind === "fire") {
        flameStream(shot.from, shot.to, () => { impact("fire", shot.to); landed(); });
      } else {
        projectile(shot.kind, shot.from, shot.to, () => { impact(shot.kind, shot.to); landed(); });
      }
    };
    later(shot.kind === "melee" ? i * 500 : i * 180, go);
  });
}

function previousPhaseEvent(ev, inf) {
  if (!ev || !ev.phase || ev.round === undefined || ev.round === null) return false;
  return Number(ev.round) !== Number(inf.turn) || ev.phase !== inf.phase;
}
function hasRoute(ev) {
  return (ev.moves || []).some(m => m.route && m.route.length > 1) || (ev.shots || []).some(s => s.route && s.route.length > 1);
}
function playsBeforeAnnounce(ev) {
  return previousPhaseEvent(ev, pendingAnnounce) || (pendingAnnounce.phase === "build" && fxQueue.some(hasRoute));
}
function maybeAnnounce() {
  if (!pendingAnnounce || fxBusy || walking > 0) return;
  if (fxQueue.length && playsBeforeAnnounce(fxQueue[0])) return;
  if (pendingAnnounce.phase === "build" && fxQueue.some(hasRoute)) return;
  const inf = pendingAnnounce;
  pendingAnnounce = null;
  showPhaseAnnounce(inf);
}
function pumpFx() {
  if (fxBusy) return;
  maybeAnnounce();
  if (pendingAnnounce && fxQueue.length && !playsBeforeAnnounce(fxQueue[0])) { later(150, pumpFx); return; }
  const wait = announceUntil - performance.now();
  if (wait > 0) { later(wait + 60, pumpFx); return; }
  const ev = fxQueue.shift();
  if (!ev) return;
  fxBusy = true;
  playEvent(ev, () => {
    fxBusy = false;
    pendingSeqs.delete(ev.seq);
    if (args) buildMarks();
    pumpFx();
  });
}
function queueFx() {
  const fx = args.fx;
  if (!fx || !fx.events) return;
  let added = false;
  for (const ev of fx.events) {
    const id = `${fxGameId()}:${ev.seq}`;
    if (playedFx.has(id)) continue;
    rememberFx(id);
    fxQueue.push(ev);
    pendingSeqs.add(ev.seq);
    added = true;
    eventActorIds(ev).forEach(hidePiece);
    actorStarts(ev).forEach(({ actor, pos }) => takeGhost(actor, pos));
    const ghosts = (ev.hits || []).filter(h => h.destroyed && !h.attacker && !actorGhosts.has(h.id) && h.kind !== "building" && h.kind !== "base").map(h => {
      const node = ghostToken(h.name, h.faction, h.pos, h.id);
      node.userData.pos = h.pos;
      return node;
    });
    if (ghosts.length) preGhosts.set(ev.seq, ghosts);
  }
  if (added) { buildMarks(); later(300, pumpFx); }
  maybeAnnounce();
}
// Dernier déplacement (hors journal de bord) : la pièce refait son trajet.
function animateLastMove() {
  const move = args.last_move;
  if (!move || !move.seq || animatedMoves.has(move.seq)) return;
  animatedMoves.add(move.seq);
  saveJSON("lw_animated_moves", [...animatedMoves].slice(-40));
  if (args.fx && args.fx.events && args.fx.events.some(ev => (ev.moves || []).length || (ev.shots || []).some(s => s.route))) return;
  const route = move.route || [];
  const piece = (args.entities || []).find(p => p.id === move.unit_id);
  if (!piece || route.length < 2) return;
  hidePiece(piece.id);
  const ghost = ghostToken(piece.name, piece.faction, route[0], piece.id);
  walkNode(ghost, route, () => { removeNode(ghost); showPiece(piece.id); });
}

// --- Annonces et fenêtres -----------------------------------
function lockPageDuring(ms) {
  try {
    const hostWin = window.parent;
    const doc = hostWin && hostWin.document;
    if (!doc || !doc.body) return;
    let veil = doc.getElementById("lw-announce-veil");
    if (!veil) {
      veil = doc.createElement("div");
      veil.id = "lw-announce-veil";
      veil.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:transparent;cursor:wait;";
      doc.body.appendChild(veil);
    }
    if (hostWin.__lwVeilTimer) hostWin.clearTimeout(hostWin.__lwVeilTimer);
    hostWin.__lwVeilTimer = hostWin.setTimeout(() => { const old = doc.getElementById("lw-announce-veil"); if (old) old.remove(); }, ms);
  } catch (e) { /* page parente inaccessible */ }
}
function drawPhaseAnnounce() {
  const inf = args.phase_banner;
  if (!inf || !inf.key) return;
  const id = `phase:${inf.key}`;
  if (playedFx.has(id)) return;
  rememberFx(id);
  pendingAnnounce = inf;
}
function showPhaseAnnounce(inf) {
  announceUntil = performance.now() + 2250;
  lockPageDuring(2250);
  const build = String(inf.text).includes("production");
  const theme = build ? { dark: "#052e1a", mid: "#166534", light: "#22c55e", icon: "⚒" } : { dark: "#3b0a0a", mid: "#991b1b", light: "#ef4444", icon: "⚔" };
  const div = document.createElement("div");
  div.className = "lw3d-phase";
  div.style.background = `linear-gradient(180deg, ${theme.light}, ${theme.mid} 45%, ${theme.dark})`;
  div.innerHTML = `<div class="medal" style="background:${theme.dark}">${theme.icon}</div><div><div class="title"></div><div class="turn">— TOUR ${inf.turn} —</div></div>`;
  div.querySelector(".title").textContent = String(inf.text).toUpperCase();
  overlay.appendChild(div);
  requestAnimationFrame(() => div.classList.add("show"));
  setTimeout(() => { div.style.transition = "opacity .45s"; div.style.opacity = "0"; }, 1780);
  setTimeout(() => div.remove(), 2300);
  // Petit mouvement de caméra pour marquer la nouvelle phase.
}
function drawNotice() {
  const inf = args.notice;
  if (!inf || !inf.key) return;
  const id = `notice:${inf.key}`;
  if (playedFx.has(id)) return;
  rememberFx(id);
  const div = document.createElement("div");
  div.className = "lw3d-notice";
  div.innerHTML = `<div class="t"></div>`;
  div.querySelector(".t").textContent = inf.title;
  (inf.lines || []).forEach(line => { const l = document.createElement("div"); l.className = "l"; l.textContent = line; div.appendChild(l); });
  overlay.appendChild(div);
  setTimeout(() => { div.style.opacity = "0"; }, 2800);
  setTimeout(() => div.remove(), 3250);
}
let pendingTurnPop = null, turnPopTimer = null;
function drawTurnPop() {
  const inf = args.turn_pop;
  if (!inf || !inf.key) { pendingTurnPop = null; return; }
  const id = `turnpop:${inf.key}`;
  if (playedFx.has(id)) return;
  rememberFx(id);
  pendingTurnPop = inf;
  if (!turnPopTimer) turnPopTimer = setInterval(maybeTurnPop, 150);
}
function maybeTurnPop() {
  if (!pendingTurnPop) { clearInterval(turnPopTimer); turnPopTimer = null; return; }
  if (fxBusy || fxQueue.length || pendingAnnounce || walking > 0 || performance.now() < announceUntil) return;
  const inf = pendingTurnPop;
  pendingTurnPop = null;
  clearInterval(turnPopTimer); turnPopTimer = null;
  try {
    const doc = window.parent.document;
    const old = doc.getElementById("lw-turn-pop");
    if (old) old.remove();
    const badgeEl = doc.querySelector(".lw-phase-badge");
    const r = badgeEl ? badgeEl.getBoundingClientRect() : null;
    const pop = doc.createElement("div");
    pop.id = "lw-turn-pop";
    const top = r && r.height ? r.bottom + 8 : 110;
    const left = r && r.height ? r.left : 24;
    pop.style.cssText = `position:fixed;top:${top}px;left:${left}px;z-index:2147482000;pointer-events:none;`
      + "padding:8px 20px;border-radius:10px;background:linear-gradient(180deg,#3a2a12,#1c1408);"
      + "color:#fde68a;font-weight:900;font-size:18px;letter-spacing:0.04em;border:2px solid #e7b93e;"
      + "font-family:Cinzel,Georgia,'Times New Roman',serif;"
      + "box-shadow:0 6px 18px rgba(0,0,0,0.45);opacity:0;transform:translateY(-6px);"
      + "transition:opacity 160ms ease,transform 160ms ease;";
    pop.textContent = inf.text + (inf.sub ? ` — ${inf.sub}` : "");
    doc.body.appendChild(pop);
    requestAnimationFrame(() => { pop.style.opacity = "1"; pop.style.transform = "translateY(0)"; });
    setTimeout(() => { pop.style.opacity = "0"; pop.style.transform = "translateY(-6px)"; }, 3000);
    setTimeout(() => pop.remove(), 3250);
  } catch (e) { /* page parente inaccessible */ }
}

// Fiche de la pièce survolée par la souris, à côté de la pièce
// (args.piece_cards, envoyée par le jeu) : plus besoin de cliquer.
let hoverCardId = null;
function hideHoverCard() {
  hoverCardId = null;
  const old = document.getElementById("lw3d-card");
  if (old) old.remove();
}
function placeCard() {
  const box = document.getElementById("lw3d-card");
  if (!box || hoverCardId === null) return;
  const obj = pieceObjs.get(hoverCardId);
  let left = 20, top = 20;
  if (obj) {
    const p = obj.position.clone(); p.y += 0.6;
    p.project(camera);
    const w = stage.clientWidth, h = stage.clientHeight;
    const sx = (p.x + 1) / 2 * w, sy = (1 - p.y) / 2 * h;
    left = sx + 40; top = sy - 40;
    if (left + box.offsetWidth > w - 6) left = sx - box.offsetWidth - 40;
  }
  left = clamp(left, 6, Math.max(6, stage.clientWidth - box.offsetWidth - 6));
  top = clamp(top, 6, Math.max(6, stage.clientHeight - box.offsetHeight - 6));
  box.style.left = `${left}px`; box.style.top = `${top}px`;
}
function showHoverCard(cell) {
  const piece = cell && args && !args.banner
    ? (args.entities || []).find(p => p.pos[0] === cell[0] && p.pos[1] === cell[1])
    : null;
  const card = piece && args.piece_cards ? args.piece_cards[String(piece.id)] : null;
  if (!card) { hideHoverCard(); return; }
  let box = document.getElementById("lw3d-card");
  if (!box) {
    box = document.createElement("div");
    box.id = "lw3d-card";
    stage.appendChild(box);
  }
  hoverCardId = piece.id;
  const bonus = (card.bonus || []).length
    ? `<div style="margin-top:6px;font-weight:700;color:#f1d68b">Capacités</div><ul style="margin:3px 0 0 18px;padding:0">${card.bonus.map(b => `<li>${b}</li>`).join("")}</ul>`
    : "";
  box.innerHTML = `<div style="font-family:Cinzel,Georgia,serif;font-weight:800;color:#f1d68b;margin:0 0 5px 0">${card.title}</div>`
    + `<div style="margin-bottom:5px">${card.header}</div>`
    + `<div>${card.lines.join("<br>")}</div>` + bonus;
  placeCard();
}
// Après un nouveau rendu : fiche de la case survolée mise à jour.
function drawCard() {
  if (hovered) showHoverCard(parseKey(hovered)); else hideHoverCard();
}

function drawVictory() {
  overlay.querySelectorAll(".lw3d-victory").forEach(n => n.remove());
  const banner = args.banner;
  if (!banner || !banner.text) return;
  const colors = shared.FACTION_COLORS[banner.faction] || shared.FACTION_COLORS[0];
  const div = document.createElement("div");
  div.className = "lw3d-victory";
  div.innerHTML = `<div class="ribbon"></div>`;
  const ribbon = div.querySelector(".ribbon");
  ribbon.textContent = `🏆 ${banner.text}`;
  ribbon.style.background = colors.fill;
  if (banner.image) { const img = document.createElement("img"); img.src = banner.image; img.alt = ""; div.appendChild(img); }
  overlay.appendChild(div);
}

// ------------------------------------------------------------
// BOUCLE D'AFFICHAGE
// ------------------------------------------------------------
// Dessin à la demande : rien n'est redessiné quand rien ne bouge.
// Les animations d'ambiance (cibles qui pulsent, pièce choisie qui flotte,
// drapeaux) tournent à 15 images/s seulement.
let lastFrame = 0;
let dirty = true;
let shadowDirty = true;
let lastAmbient = 0;
const AMBIENT_MS = 66;
function invalidate(shadows = true) {
  dirty = true;
  if (shadows) shadowDirty = true;
}
function tick(now) {
  if (document.hidden) return;
  const animating = tweens.length > 0;
  if (animating) runTweens(now);
  const moved = controls.update();
  const ambient = (pulsing.length > 0 || anySelected) && now - lastAmbient >= AMBIENT_MS;
  if (!dirty && !animating && !moved && !ambient) return;
  if (ambient) {
    lastAmbient = now;
    const pulse = 0.55 + 0.45 * Math.sin(now / 260);
    pulsing.forEach(m => { m.opacity = m.userData.base * (0.45 + 0.55 * pulse); });
    for (const obj of pieceObjs.values()) {
      if (obj.userData.flag) obj.userData.flag.rotation.y = Math.sin(now / 500 + obj.position.x) * 0.35;
    }
  }
  orientBillboards(now);
  // Ombres recalculées seulement quand la scène change (pas à chaque image).
  if (shadowDirty || animating) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; }
  if (hoverCardId !== null) placeCard();
  renderer.render(scene, camera);
  dirty = false;
  lastFrame = now;
}

// ------------------------------------------------------------
// API APPELÉE PAR index.html
// ------------------------------------------------------------
export function init(container, sharedApi) {
  shared = sharedApi;
  buildDom(container);
  buildScene();
  // Modèles chargés dès l'ouverture de la 3D : une unité qui vient d'être
  // construite apparaît directement en figurine.
  if (args) preloadModels(args);
}

export function show() {
  if (running) return;
  running = true;
  invalidate();
  host.style.display = "";
  renderer.setAnimationLoop(tick);
  resize();
}

export function hide() {
  if (!running) return;
  running = false;
  renderer.setAnimationLoop(null);
  host.style.display = "none";
}

let firstRender = true;
export function render(newArgs) {
  if (newArgs.revision !== renderedRevision) {
    locked = false; lockedAt = 0;
    if (unlockTimer) { clearTimeout(unlockTimer); unlockTimer = null; }
    renderedRevision = newArgs.revision;
    host.classList.remove("locked");
    args = newArgs;
    if (!hovered) setInfo("Clique sur une case ou une pièce.");
    else { const c = parseKey(hovered); try { setInfo(describeCell(c[0], c[1])); } catch (e) { setInfo("Clique sur une case ou une pièce."); } }
  }
  args = newArgs;
  preloadModels(args);
  host.classList.toggle("locked", locked);
  show();
  buildBoard(args);
  if (firstRender) { firstRender = false; restoreCamera(); syncAngleSelect(); }
  buildPieces();
  buildHighlights();
  buildMarks();
  pruneTextures();
  if (hovered) { const c = parseKey(hovered); hoverRing.position.copy(world(c, 0.02)); }
  invalidate();
  if (args.banner) {
    drawVictory();
  } else {
    overlay.querySelectorAll(".lw3d-victory").forEach(n => n.remove());
    drawPhaseAnnounce();
    drawNotice();
    animateLastMove();
    queueFx();
    maybeAnnounce();
    drawTurnPop();
    drawCard();
  }
  resize();
}
