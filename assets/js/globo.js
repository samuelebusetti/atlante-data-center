import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const COLORS = { ocean: 0x121b20, land: 0x4d636d, border: 0x33444c, now: 0xffb02e, planned: 0xa99bff };
const MAX_BAR = 0.55; // altezza della barra più alta, in raggi terrestri
const UP = new THREE.Vector3(0, 1, 0);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

export function toVector(lat, lon, radius = 1) {
  const phi = THREE.MathUtils.degToRad(90 - lat);
  const theta = THREE.MathUtils.degToRad(lon + 180);
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

/** TopoJSON -> elenco di archi in [lon, lat]. */
function decodeArcs(topology) {
  const { scale, translate } = topology.transform;
  return topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
}

function landPolygons(topology, arcs) {
  const ring = (indices) => indices.flatMap((index) =>
    index < 0 ? [...arcs[~index]].reverse() : arcs[index]);
  return topology.objects.countries.geometries.flatMap((geometry) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.arcs] : geometry.arcs;
    return polygons.map((polygon) => polygon.map(ring));
  });
}

/** Rende continua la longitudine degli anelli che attraversano il meridiano 180°. */
function unwrap(ring) {
  let turn = 0;
  const points = ring.map(([lon, lat], index) => {
    if (index) {
      const jump = lon - ring[index - 1][0];
      if (jump > 180) turn -= 360;
      if (jump < -180) turn += 360;
    }
    return [lon + turn, lat];
  });
  const [first] = points;
  const last = points[points.length - 1];
  // L'Antartide gira attorno al polo: l'anello si chiude passando dal bordo della mappa.
  if (Math.abs(last[0] - first[0]) > 180) points.push([last[0], -90], [first[0], -90]);
  return points;
}

/** Disegna le terre su una mappa piatta nascosta e la usa per decidere dove mettere i punti. */
function landDots(polygons) {
  const width = 1440;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  for (const polygon of polygons) {
    context.beginPath();
    for (const ring of polygon.map(unwrap)) {
      for (const shift of [-360, 0, 360]) {
        ring.forEach(([lon, lat], index) => {
          const x = (lon + shift + 180) / 360 * width;
          const y = (90 - lat) / 180 * height;
          if (index) context.lineTo(x, y);
          else context.moveTo(x, y);
        });
        context.closePath();
      }
    }
    context.fill('evenodd');
  }
  const { data } = context.getImageData(0, 0, width, height);

  const positions = [];
  const step = 1.05;
  for (let lat = -84; lat <= 84; lat += step) {
    const count = Math.round(360 / step * Math.cos(THREE.MathUtils.degToRad(lat)));
    for (let index = 0; index < count; index += 1) {
      const lon = -180 + 360 * index / count;
      const x = Math.floor((lon + 180) / 360 * width);
      const y = Math.floor((90 - lat) / 180 * height);
      if (data[(y * width + x) * 4 + 3] > 127) positions.push(toVector(lat, lon, 1.001));
    }
  }

  const mesh = new THREE.InstancedMesh(
    new THREE.CircleGeometry(0.0056, 6),
    new THREE.MeshBasicMaterial({ color: COLORS.land }),
    positions.length,
  );
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const forward = new THREE.Vector3(0, 0, 1);
  const unit = new THREE.Vector3(1, 1, 1);
  positions.forEach((position, index) => {
    rotation.setFromUnitVectors(forward, position.clone().normalize());
    mesh.setMatrixAt(index, matrix.compose(position, rotation, unit));
  });
  return mesh;
}

function borderLines(arcs) {
  const points = [];
  for (const arc of arcs) {
    for (let index = 1; index < arc.length; index += 1) {
      const [lon0, lat0] = arc[index - 1];
      const [lon1, lat1] = arc[index];
      if (Math.abs(lon1 - lon0) > 180) continue; // salto da un bordo all'altro della mappa
      const pieces = Math.max(1, Math.ceil(Math.hypot(lon1 - lon0, lat1 - lat0) / 2));
      for (let piece = 0; piece < pieces; piece += 1) {
        for (const t of [piece / pieces, (piece + 1) / pieces]) {
          points.push(toVector(lat0 + (lat1 - lat0) * t, lon0 + (lon1 - lon0) * t, 1.0015));
        }
      }
    }
  }
  return new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: COLORS.border }),
  );
}

function atmosphere() {
  return new THREE.Mesh(
    new THREE.SphereGeometry(1.09, 64, 48),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          vec4 position4 = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vView = normalize(-position4.xyz);
          gl_Position = projectionMatrix * position4;
        }`,
      fragmentShader: `
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          float edge = clamp(-dot(vNormal, vView) / 0.42, 0.0, 1.0);
          gl_FragColor = vec4(0.42, 0.60, 0.68, pow(edge, 2.6) * 0.36);
        }`,
    }),
  );
}

function barMesh(color, count) {
  const geometry = new THREE.BoxGeometry(0.0095, 1, 0.0095).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ color }), count);
  mesh.frustumCulled = false;
  return mesh;
}

/** Più siti nello stesso punto si coprirebbero: li dispone in un piccolo cerchio. */
function spreadOverlaps(sites) {
  const groups = Map.groupBy
    ? Map.groupBy(sites, (site) => `${site.lat},${site.lon}`)
    : sites.reduce((map, site) => {
      const key = `${site.lat},${site.lon}`;
      return map.set(key, [...(map.get(key) ?? []), site]);
    }, new Map());
  const placed = new Map();
  for (const group of groups.values()) {
    group.forEach((site, index) => {
      const angle = index / group.length * Math.PI * 2;
      const shift = group.length > 1 ? 0.45 : 0;
      placed.set(site, {
        lat: site.lat + shift * Math.sin(angle),
        lon: site.lon + shift * Math.cos(angle) / Math.cos(THREE.MathUtils.degToRad(site.lat)),
      });
    });
  }
  return sites.map((site) => placed.get(site));
}

export function createGlobe({ canvas, labels, topology, sites, cities, maxPower, margins, onHover, onSelect }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = !reducedMotion;
  controls.rotateSpeed = 0.55;
  controls.minDistance = 1.9;
  controls.maxDistance = 9;

  const arcs = decodeArcs(topology);
  scene.add(
    new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), new THREE.MeshBasicMaterial({ color: COLORS.ocean })),
    landDots(landPolygons(topology, arcs)),
    borderLines(arcs),
    atmosphere(),
  );

  const nowBars = barMesh(COLORS.now, sites.length);
  const plannedBars = barMesh(COLORS.planned, sites.length);
  scene.add(nowBars, plannedBars);
  const bars = spreadOverlaps(sites).map(({ lat, lon }) => {
    const normal = toVector(lat, lon);
    return {
      normal,
      rotation: new THREE.Quaternion().setFromUnitVectors(UP, normal),
      now: 0, planned: 0, targetNow: 0, targetPlanned: 0,
    };
  });

  const cityMarks = cities.map((city) => {
    const normal = toVector(city.lat, city.lon);
    const color = getComputedStyle(document.documentElement).getPropertyValue(`--${city.id}`).trim();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.011, 0.018, 32),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    ring.position.copy(normal).multiplyScalar(1.004);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    scene.add(ring);
    const label = document.createElement('div');
    label.className = 'city-label';
    label.textContent = city.nome;
    label.style.color = color;
    labels.append(label);
    return { normal, label, ring };
  });

  // Anello bianco attorno ai siti con novità recenti, più uno che si allarga sul sito scelto.
  function siteRing(opacity) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.013, 0.0175, 32),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity }),
    );
    scene.add(ring);
    return ring;
  }
  function putRing(ring, index) {
    ring.position.copy(bars[index].normal).multiplyScalar(1.003);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), bars[index].normal);
  }
  let newsRings = [];
  const pulseRing = siteRing(0);
  let pulse = null;

  function stepPulse(now) {
    const t = (now - pulse) / 3600;
    if (t >= 1) {
      pulse = null;
      pulseRing.material.opacity = 0;
      return;
    }
    const wave = reducedMotion ? 0.5 : (t * 3) % 1; // tre onde
    pulseRing.scale.setScalar(markScale() * (1 + wave * 3));
    pulseRing.material.opacity = 1 - wave;
  }

  let width = 0;
  let height = 0;
  let needsRender = true;
  let flight = null;
  let hovered = -1;

  /** Barre e anelli mantengono circa la stessa dimensione sullo schermo quando si fa zoom. */
  const markScale = () => THREE.MathUtils.clamp((camera.position.length() - 1) / 3, 0.35, 1.6);

  const matrix = new THREE.Matrix4();
  const base = new THREE.Vector3();
  const size = new THREE.Vector3();
  function placeBar(mesh, index, bar, from, length) {
    base.copy(bar.normal).multiplyScalar(1 + from);
    const thickness = length > 0 ? markScale() : 0;
    size.set(thickness, Math.max(length, 1e-6), thickness);
    mesh.setMatrixAt(index, matrix.compose(base, bar.rotation, size));
  }

  function updateBars() {
    let moving = false;
    bars.forEach((bar, index) => {
      for (const [key, target] of [['now', bar.targetNow], ['planned', bar.targetPlanned]]) {
        const gap = target - bar[key];
        if (Math.abs(gap) > 0.0005 && !reducedMotion) {
          bar[key] += gap * 0.2;
          moving = true;
        } else {
          bar[key] = target;
        }
      }
      placeBar(nowBars, index, bar, 0, bar.now);
      placeBar(plannedBars, index, bar, bar.now, bar.planned);
    });
    nowBars.instanceMatrix.needsUpdate = true;
    plannedBars.instanceMatrix.needsUpdate = true;
    return moving;
  }

  const projected = new THREE.Vector3();
  function toScreen(point) {
    projected.copy(point).project(camera);
    return { x: (projected.x + 1) / 2 * width, y: (1 - projected.y) / 2 * height };
  }
  // Un punto della superficie è visibile se guarda verso la camera, oltre l'orizzonte.
  const isVisible = (normal) => normal.dot(camera.position) > 1;

  function placeLabels() {
    // Le etichette vicine si scostano in verticale per non sovrapporsi.
    const shown = [];
    for (const { normal, label, ring } of cityMarks) {
      ring.scale.setScalar(markScale());
      label.style.display = isVisible(normal) ? '' : 'none';
      if (isVisible(normal)) shown.push({ label, ...toScreen(normal) });
    }
    shown.sort((a, b) => a.y - b.y);
    shown.forEach((item, index) => {
      item.top = item.y - 7;
      const previous = shown[index - 1];
      if (previous && item.top < previous.top + 15) item.top = previous.top + 15;
      item.label.style.transform = `translate(${item.x}px, ${item.top}px)`;
    });
  }

  function siteAt(x, y) {
    let best = -1;
    let bestDistance = 11;
    bars.forEach((bar, index) => {
      const length = bar.now + bar.planned;
      if (length <= 0 || !isVisible(bar.normal)) return;
      const a = toScreen(bar.normal);
      const b = toScreen(size.copy(bar.normal).multiplyScalar(1 + length));
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const distance = Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  }

  function hover(event) {
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    hovered = siteAt(x, y);
    canvas.classList.toggle('hit', hovered >= 0);
    onHover(hovered >= 0 ? sites[hovered] : null, x, y);
  }
  canvas.addEventListener('pointermove', (event) => {
    if (event.buttons === 0) hover(event);
    else onHover(null);
  });
  canvas.addEventListener('pointerleave', () => onHover(null));
  let pressed = null;
  canvas.addEventListener('pointerdown', (event) => {
    pressed = { x: event.clientX, y: event.clientY };
    flight = null;
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 6) return;
    hover(event);
    if (hovered >= 0) onSelect(sites[hovered]);
  });
  controls.addEventListener('change', () => { needsRender = true; });

  function resize() {
    const previousFit = fitDistance();
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Il globo si centra nello spazio lasciato libero dai testi.
    const { left, right, top, bottom } = margins();
    camera.setViewOffset(width, height, (right - left) / 2, (bottom - top) / 2, width, height);
    const zoom = previousFit ? camera.position.length() / previousFit : 1;
    camera.position.setLength(fitDistance() * zoom);
    needsRender = true;
  }

  /** Distanza a cui il globo riempie lo spazio libero. */
  function fitDistance() {
    if (!width) return 0;
    const { left, right, top, bottom } = margins();
    const radius = Math.min(width - left - right, height - top - bottom) / 2 / 1.08;
    const slope = radius / (height / 2) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    return Math.min(controls.maxDistance, 1 / Math.sin(Math.atan(slope)));
  }

  function flyTo(lat, lon, closeness = 1) {
    onHover(null);
    const target = toVector(lat, lon, Math.max(controls.minDistance, fitDistance() * closeness));
    if (reducedMotion) {
      camera.position.copy(target);
      controls.update();
      return;
    }
    flight = { from: camera.position.clone(), to: target, start: performance.now(), duration: 900 };
  }

  function stepFlight(now) {
    const t = Math.min(1, (now - flight.start) / flight.duration);
    const eased = t * t * (3 - 2 * t);
    const from = flight.from.clone().normalize();
    const to = flight.to.clone().normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(from, to);
    const partial = new THREE.Quaternion().slerp(turn, eased);
    const distance = THREE.MathUtils.lerp(flight.from.length(), flight.to.length(), eased);
    camera.position.copy(from.applyQuaternion(partial)).setLength(distance);
    if (t === 1) flight = null;
    needsRender = true;
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (flight) stepFlight(now);
    controls.update();
    if (pulse !== null) {
      stepPulse(now);
      needsRender = true;
    }
    if (!needsRender) return;
    needsRender = updateBars();
    for (const ring of newsRings) ring.scale.setScalar(markScale());
    camera.updateMatrixWorld();
    placeLabels();
    renderer.render(scene, camera);
  }

  camera.position.copy(toVector(36, -46, 4));
  resize();
  new ResizeObserver(resize).observe(canvas);
  requestAnimationFrame(frame);

  return {
    flyTo,
    /** Evidenzia i siti indicati; un elenco vuoto toglie gli anelli. */
    highlight(chosen) {
      for (const ring of newsRings) {
        scene.remove(ring);
        ring.geometry.dispose();
        ring.material.dispose();
      }
      newsRings = chosen.map((site) => {
        const ring = siteRing(0.9);
        putRing(ring, sites.indexOf(site));
        return ring;
      });
      needsRender = true;
    },
    pulse(site) {
      putRing(pulseRing, sites.indexOf(site));
      pulse = performance.now();
      needsRender = true;
    },
    /** values: [{ now, planned }] in MW, nello stesso ordine dei siti. */
    setPower(values) {
      values.forEach(({ now, planned }, index) => {
        bars[index].targetNow = now / maxPower * MAX_BAR;
        bars[index].targetPlanned = planned / maxPower * MAX_BAR;
      });
      needsRender = true;
    },
  };
}
