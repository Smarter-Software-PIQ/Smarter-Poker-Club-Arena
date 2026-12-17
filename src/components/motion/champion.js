import * as T from 'three';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import din from './champion-black.json';
import regular from './champion-label.json';
export async function create(input, assets) {
  const bold = new FontLoader().parse(din),
    sans = new FontLoader().parse(regular);
  const { sin, cos, PI, exp, pow } = Math,
    tau = 2 * PI,
    cl = (x) => Math.max(0, Math.min(1, x)),
    E = (x) => cl(x) ** 2 * (3 - 2 * cl(x)),
    ease = (x) => 1 - (1 - cl(x)) ** 3;
  let seed = 1213;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const repeat = (n, f) => Array.from({ length: n }, (_, i) => f(i, (i * tau) / n)),
    V = (...x) => new T.Vector3(...x);
  const W = 1080,
    H = 1920,
    r = new T.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
  r.setSize(W, H, false);
  r.toneMapping = T.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.09;
  const scene = new T.Scene(),
    cam = new T.PerspectiveCamera(45, W / H, 0.055, 110);
  scene.add(cam);
  scene.background = new T.Color(0x010516);
  scene.fog = new T.FogExp2(0x020b21, 0.023);
  const add = (p, b, x = 0, y = 0, z = 0) => {
      p.add(b);
      b.position.set(x, y, z);
      return b;
    },
    group = (p, ...a) => add(p, new T.Group(), ...a),
    mesh = (p, g, m, ...a) => add(p, new T.Mesh(g, m), ...a);
  const box = (p, m, x, y, z, w, h, d) => mesh(p, new T.BoxGeometry(w, h, d), m, x, y, z);
  const metal = (color, roughness = 0.15, metalness = 0.95) =>
      new T.MeshStandardMaterial({ color, roughness, metalness }),
    lit = (color, v = 1) =>
      new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(v) });
  const silver = metal(0xdbeaff, 0.106),
    graphite = metal(0x132442, 0.235),
    black = metal(0x020611, 0.24, 0.19),
    blue = metal(0x013ac3, 0.133, 0.67),
    polar = lit(0x92edff, 3),
    laser = lit(0x147aff, 2),
    ice = metal(0x5cdcff, 0.15, 0.68);
  const paint = (w, h, f) => {
    let a = document.createElement('canvas');
    a.width = w;
    a.height = h;
    f(a.getContext('2d'), w, h);
    let tex = new T.CanvasTexture(a);
    tex.colorSpace = T.SRGBColorSpace;
    return tex;
  };
  const hdri = paint(2048, 1024, (g, w, h) => {
    g.fillStyle = '#040815';
    g.fillRect(0, 0, w, h);
    for (let [y, d, c] of [
      [40, 160, '#aac8ff'],
      [225, 30, '#f3fdff'],
      [334, 30, '#3476dc'],
      [394, 83, '#ecfaff'],
      [575, 10, '#bdfaff'],
      [661, 155, '#114698'],
      [850, 88, '#92d9ff'],
    ]) {
      g.fillStyle = c;
      g.fillRect(0, y, w, d);
    }
    for (let i = 0; i < 100; i++) {
      g.fillStyle = ['#ffffff', '#142642', '#040b1e', '#0253bc', '#8eefff'][i % 5];
      g.fillRect(random() * w, 115 + random() * 470, 4 + random() * 80, 74 + random() * 500);
    }
  });
  hdri.mapping = T.EquirectangularReflectionMapping;
  scene.environment = hdri;
  scene.environmentIntensity = 1.75;
  const key = add(scene, new T.DirectionalLight(0xf2fdff, 2.1), 4, 5, 6),
    fill = add(scene, new T.PointLight(0x38a9ff, 93, 16), -5, 3, 2),
    back = add(scene, new T.PointLight(0x007aff, 185, 17), 0, 4, -3);
  const halo = paint(256, 256, (g) => {
    let a = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    for (let [k, c] of [
      [0, '#fff'],
      [0.095, '#ffffffad'],
      [0.28, '#ffffff42'],
      [0.61, '#ffffff0d'],
      [1, '#ffffff00'],
    ])
      a.addColorStop(k, c);
    g.fillStyle = a;
    g.fillRect(0, 0, 256, 256);
  });
  function soft(p, x, y, z, w, h, color, strength = 1) {
    let s = add(
      p,
      new T.Sprite(
        new T.SpriteMaterial({
          map: halo,
          color,
          blending: T.AdditiveBlending,
          opacity: strength,
          depthWrite: false,
          toneMapped: false,
        })
      ),
      x,
      y,
      z
    );
    s.scale.set(w, h, 1);
    return s;
  }
  function lens(p, x, y, z) {
    let a = group(p, x, y, z);
    soft(a, 0, 0, 0, 4, 4, 0x40baff);
    soft(a, 0, 0, 0.01, 8, 0.086, 0x87ecff);
    soft(a, 0, 0, 0.02, 0.54, 0.54, 0xffffff);
    return a;
  }
  const drum = (p, y, a, b, h, m, n = 128) =>
    mesh(p, new T.CylinderGeometry(a, b, h, n, 1, a >= 15 && m.side === T.BackSide), m, 0, y, 0);
  function pipe(p, points, m, d, closed = false) {
    return mesh(
      p,
      new T.TubeGeometry(
        new T.CatmullRomCurve3(points, closed),
        Math.max(40, points.length * 2),
        d,
        7,
        closed
      ),
      m
    );
  }
  function inst(p, g, m, items) {
    let b = add(p, new T.InstancedMesh(g, m, items.length)),
      dummy = new T.Object3D();
    items.forEach(([x, y, z, rx, ry, rz, w, h, d], i) => {
      dummy.position.set(x, y, z);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      b.setMatrixAt(i, dummy.matrix);
    });
    return b;
  }
  const alloy = metal(0xf0fcff, 0.19, 0.58);
  alloy.emissive.setHex(0x566890);
  const time = { value: 0 };
  alloy.onBeforeCompile = (s) => {
    s.uniforms.beat = time;
    s.vertexShader =
      'varying vec3 point; varying vec3 local;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\npoint=(modelMatrix*vec4(position,1.)).xyz;local=position;'
      );
    s.fragmentShader =
      'uniform float beat; varying vec3 point; varying vec3 local;\n' +
      s.fragmentShader.replace(
        '#include <opaque_fragment>',
        `float glint=pow(max(0.,cos(point.x*.45-point.y*.21-beat*2.24)),38.);float d=local.y+.03*local.x;outgoingLight=outgoingLight*(.27+.94*smoothstep(-.26,.25,d)+.53*exp(-pow(abs(d+.32)*17.,2.)))+glint*vec3(.77,1.04,1.28);
#include <opaque_fragment>`
      );
  };
  function type(p, str, y, z, width, ht, m, wide = false, spacing = 0.056, slant = 0) {
    let a = group(p, 0, y, z),
      x = 0;
    for (let ch of str) {
      if (!(wide ? regular : din).glyphs[ch]) ch = ' ';
      if (ch === ' ') {
        x += 0.39;
        continue;
      }
      let geo = new TextGeometry(ch, {
        font: wide ? sans : bold,
        size: 1,
        depth: wide ? 0.046 : 0.108,
        bevelThickness: wide ? 0.005 : 0.015,
        bevelSize: wide ? 0.004 : 0.009,
        bevelSegments: 4,
        curveSegments: 12,
      });
      geo.translate(0, -0.356, 0);
      geo.applyMatrix4(new T.Matrix4().set(1, slant, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1));
      geo.computeBoundingBox();
      let box = geo.boundingBox;
      const advance = box.max.x - box.min.x;
      geo.translate(-box.min.x, 0, 0);
      mesh(a, geo, [m, silver], x, 0, 0);
      if (!wide) mesh(a, geo, [ice, graphite], x, -0.024, -0.097);
      x += advance + spacing;
    }
    x -= spacing;
    a.children.forEach((b) => (b.position.x -= x / 2));
    a.scale.set(width / x, ht / 0.712, ht / 0.712);
    return a;
  }
  const award = group(scene);
  for (let [y, a, b, h, m, n] of [
    [-3.45, 2.02, 1.91, 0.2, silver],
    [-3.29, 1.91, 2.01, 0.13, graphite],
    [-3.21, 1.91, 1.91, 0.047, polar],
    [-2.91, 1.7, 1.91, 0.55, black],
    [-2.59, 1.63, 1.78, 0.117, silver],
    [-2.49, 1.51, 1.62, 0.1, blue],
    [-2.38, 1.31, 1.57, 0.14, silver],
    [-2.24, 1.03, 1.36, 0.16, graphite],
    [-2.14, 1.02, 1.15, 0.06, polar],
  ])
    drum(award, y, a, b, h, m, n);
  inst(
    award,
    new T.BoxGeometry(),
    silver,
    repeat(124, (i, a) => [1.99 * sin(a), -3.31, 1.99 * cos(a), 0, a, 0, 0.023, 0.079, 0.028])
  );
  const inscription = type(award, 'SMARTER.POKER', -2.915, 1.91, 2.55, 0.19, alloy, true, 0.105, 0);
  inscription.children.forEach((b) => {
    let t = ((b.position.x + 0.35) * inscription.scale.x) / 1.86;
    b.position.z += (1.86 * (cos(t) - 1)) / inscription.scale.z;
    b.position.x = (1.86 * sin(t)) / inscription.scale.x - 0.35;
    b.rotation.y = t;
  });
  const head = group(award, 0, 1.31, 0);
  const sp = new T.Shape();
  sp.moveTo(0, 2.41);
  sp.bezierCurveTo(0.65, 1.47, 2.21, 0.53, 2.21, -0.38);
  sp.bezierCurveTo(2.21, -1.65, 0.83, -1.97, 0.225, -1.09);
  sp.quadraticCurveTo(0.3, -1.89, 0.93, -2.14);
  sp.lineTo(-0.93, -2.14);
  sp.quadraticCurveTo(-0.3, -1.89, -0.225, -1.09);
  sp.bezierCurveTo(-0.83, -1.97, -2.21, -1.65, -2.21, -0.38);
  sp.bezierCurveTo(-2.21, 0.53, -0.65, 1.47, 0, 2.41);
  for (let [s, z, d, b, m] of [
    [1, -0.35, 0.51, 0.102, silver],
    [0.957, 0.214, 0.077, 0.054, graphite],
    [0.92, 0.321, 0.04, 0.021, polar],
    [0.897, 0.368, 0.04, 0.033, blue],
    [0.838, 0.411, 0.042, 0.045, silver],
    [0.81, 0.485, 0.037, 0.016, black],
  ]) {
    let o = mesh(
      head,
      new T.ExtrudeGeometry(sp, {
        depth: d,
        bevelSize: b,
        bevelThickness: b,
        bevelSegments: 5,
        curveSegments: 32,
      }),
      m,
      0,
      0,
      z
    );
    o.scale.set(s, s, 1);
  }
  const raw = sp.getSpacedPoints(72).slice(0, -1);
  const pos = [],
    cols = [];
  function triangle(a, b, c) {
    const tone = random(),
      color = new T.Color().setHSL(0.548 + 0.071 * random(), 0.97, 0.16 + 0.54 * tone ** 3);
    for (let v of [a, b, c]) {
      pos.push(v.x, v.y, v.z);
      cols.push(color.r, color.g, color.b);
    }
  }
  function knot(j, k) {
    const v = raw[(j + 72) % 72],
      s = 0.796 * (1 - k / 6);
    return V(v.x * s, v.y * s, 0.547 + 0.29 * (1 - s) + 0.048 * sin(j * 24 + k * 33));
  }
  for (let k = 0; k < 6; k++)
    for (let j = 0; j < 72; j++) {
      const a = knot(j, k),
        b = knot(j + 1, k),
        c = knot(j, k + 1),
        d = knot(j + 1, k + 1);
      triangle(a, b, c);
      triangle(c, b, d);
    }
  const facets = new T.BufferGeometry();
  facets.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  facets.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
  facets.computeVertexNormals();
  mesh(
    head,
    facets,
    new T.MeshStandardMaterial({
      side: T.DoubleSide,
      vertexColors: true,
      metalness: 0.68,
      roughness: 0.103,
      flatShading: true,
    })
  );
  type(head, '1', 0.018, 0.918, 0.9, 1.97, alloy, false, 0.05, 0);
  const blades = [];
  for (let i = 0; i < 8; i++) {
    let b = group(award);
    blades.push(b);
    const v = [],
      idx = [],
      edge = [[], []];
    for (let j = 0; j <= 60; j++) {
      let u = j / 60,
        a = (tau * i) / 8 + 2.47 * u,
        r = 0.83 - 0.54 * sin(PI * u) + 0.27 * u;
      for (let h = 0; h < 2; h++) {
        let f = a + (h - 0.5) * (0.66 - 0.29 * sin(u * PI)),
          p = V(r * sin(f), -2.16 + 1.31 * u, r * cos(f));
        edge[h].push(p);
        v.push(...p.toArray());
      }
      let l = 2 * j;
      if (j) idx.push(l - 2, l - 1, l, l, l - 1, l + 1);
    }
    let g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(v, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    let m = i % 2 ? blue.clone() : silver.clone();
    m.side = T.DoubleSide;
    mesh(b, g, m);
    pipe(b, edge[0], silver, 0.034);
    pipe(b, edge[1], i % 2 ? polar : ice, 0.019);
  }
  drum(award, -0.864, 1.17, 1.11, 0.138, silver);
  drum(award, -0.949, 1.09, 1.1, 0.035, laser);
  const glints = [
    lens(head, -1.9, 0.55, 0.61),
    lens(head, 0.11, 2.33, 0.23),
    lens(head, 1.78, -1.24, 0.51),
    lens(award, 1.09, -2.52, 1.24),
  ];
  const stage = group(scene);
  drum(stage, -4.34, 16, 16, 0.19, black);
  for (let [y, a, b, h, m] of [
    [-4.16, 5.44, 5.48, 0.21, graphite],
    [-4.037, 5.38, 5.4, 0.05, laser],
    [-3.96, 4.78, 5.21, 0.11, silver],
    [-3.86, 4.64, 4.78, 0.14, blue],
    [-3.761, 4.6, 4.6, 0.044, polar],
    [-3.665, 4.53, 4.59, 0.18, graphite],
    [-3.563, 4.4, 4.51, 0.019, black],
  ])
    drum(stage, y, a, b, h, m);
  for (let i = 0; i < 6; i++) {
    let r = 2.35 + 0.32 * i;
    mesh(
      stage,
      new T.TorusGeometry(r, 0.011, 6, 128),
      i % 3 ? graphite : ice,
      0,
      -3.545,
      0
    ).rotation.x = PI / 2;
  }
  const contact = paint(256, 256, (g) => {
    let d = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    d.addColorStop(0, '#000009ff');
    d.addColorStop(0.53, '#00000bfd');
    d.addColorStop(1, '#00020b00');
    g.fillStyle = d;
    g.fillRect(0, 0, 256, 256);
  });
  mesh(
    stage,
    new T.PlaneGeometry(6.9, 6.9),
    new T.MeshBasicMaterial({ map: contact, transparent: true, depthWrite: false }),
    0,
    -3.527,
    0
  ).rotation.x = -PI / 2;
  const zone = group(stage);
  inst(
    zone,
    new T.BoxGeometry(),
    ice,
    repeat(132, (j, a) => [
      4.16 * sin(a),
      -3.545,
      4.16 * cos(a),
      0,
      a,
      0,
      0.025,
      0.012,
      j % 3 ? 0.105 : 0.24,
    ])
  );
  const stands = group(scene);
  const screen = paint(4096, 256, (g, w, h) => {
    g.fillStyle = '#051845';
    g.fillRect(0, 0, w, h);
    g.font = 'bold 106px Verdana';
    g.textAlign = 'center';
    g.fillStyle = '#b1eeff';
    g.fillText('SMARTER.POKER', 1050, 170);
    g.fillText('CLUB ARENA', 3100, 170);
    for (let x = 0; x < w; x += 2048)
      for (let j = 0; j < 4; j++) {
        g.fillStyle = ['#1c60ff', '#71ceff', '#fff', '#338eff'][j];
        g.beginPath();
        g.moveTo(x + 150 + j * 55, 0);
        g.lineTo(x + 190 + j * 55, 0);
        g.lineTo(x + 60 + j * 55, h);
        g.lineTo(x + 20 + j * 55, h);
        g.fill();
      }
    g.fillStyle = '#00102f77';
    for (let y = 0; y < h; y += 6) g.fillRect(0, y, w, 2);
  });
  screen.wrapS = T.RepeatWrapping;
  screen.repeat.x = -5;
  for (let k = 0; k < 3; k++) {
    let y = -2.1 + k * 4.86,
      rad = 15 + k * 1.72;
    drum(
      stands,
      y,
      rad,
      rad,
      0.984,
      new T.MeshBasicMaterial({ map: screen, color: 0x7290c4, side: T.BackSide }),
      192
    );
    for (let h of [-0.55, 0.55, 0.71])
      drum(
        stands,
        y + h,
        rad,
        rad,
        0.059,
        new T.MeshBasicMaterial({ color: h < 0 ? 0x085cba : 0x3690cf, side: T.BackSide }),
        192
      );
    let seats = repeat(4400, (i) => {
      let a = 1.77 + random() * 2.75,
        h = random() * 3.36,
        s = 0.028 + random() * 0.057;
      return [
        (rad + 0.42 * h) * sin(a),
        y + 0.84 + h,
        (rad + 0.42 * h) * cos(a),
        0,
        a,
        0,
        s,
        2 * s,
        s,
      ];
    });
    inst(stands, new T.BoxGeometry(), lit([0x0d2957, 0x014c9c, 0x1a4266][k]), seats);
  }
  let flashes = repeat(95, (j) => {
    let a = 1.69 + random() * 2.89;
    return soft(scene, 15 * sin(a), random() * 12 - 3, 15 * cos(a), 1, 1, 0xd2faff);
  });
  const beams = repeat(20, (i, a) => {
    let roof = i >= 10,
      d = roof ? 12 : 6.85,
      x = d * sin(a * 2),
      z = d * cos(a * 2);
    const anchor = group(scene, x, roof ? 10 : -3.7, z);
    anchor.visible = z < 2;
    const rig = group(anchor);
    mesh(rig, new T.CylinderGeometry(0.24, 0.29, 0.63, 20), graphite).rotation.x = PI / 2;
    const light = mesh(rig, new T.CircleGeometry(0.212, 28), polar, 0, 0, 0.325);
    soft(rig, 0, 0, 0.36, 2.5, 2.5, 0x309bff);
    const mat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
      uniforms: {
        power: { value: 0.5 },
        shade: { value: i % 3 === 0 ? V(0.45, 0.8, 1) : V(0.054, 0.37, 1) },
      },
      vertexShader: `varying vec2 tex;void main(){tex=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 tex;uniform float power;uniform vec3 shade;void main(){float v=max(0.,sin(tex.x*3.14159));gl_FragColor=vec4(shade,v*v*pow(1.-tex.y,2.)*power);}`,
    });
    let geo = new T.PlaneGeometry(4.4, 24);
    let verts = geo.attributes.position;
    verts.setX(2, -0.17);
    verts.setX(3, 0.17);
    let shaft = mesh(rig, geo, mat, 0, 0, 12.3);
    shaft.rotation.x = PI / 2;
    return (t) => {
      let q = 0.95 * sin(t * 1.34 + i * 0.91),
        x1 = sin(a * 2 + q) * 4,
        z1 = -4 + cos(a * 2 + q) * 3;
      rig.lookAt(x1, roof ? -6 : 11, z1);
      rig.rotateOnAxis(V(0, 0, 1), 0.1 * sin(i));
      mat.uniforms.power.value =
        (0.46 + 0.74 * cl(cos(t * 2 + i)) ** 4) * cl((cam.position.z - z) / 5) * (z > 0 ? 0.12 : 1);
    };
  });
  soft(scene, 0, 1, -8, 28, 24, 0x003dff, 1.34);
  soft(scene, 0, 2, -4, 15, 11, 0x158fff, 1.48);
  const fans = repeat(12, (j) => {
    let side = j % 2 ? 1 : -1,
      x = side * (3.6 + (j % 6) * 0.37),
      y = -3.58,
      z = -4.3 - (j % 3);
    let b = group(scene, x, y, z);
    let geo = new T.PlaneGeometry(1.96, 21),
      v = geo.attributes.position;
    v.setX(2, -0.035);
    v.setX(3, 0.035);
    let m = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
      uniforms: { intensity: { value: 1 } },
      vertexShader: `varying vec2 a;void main(){a=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 a;uniform float intensity;void main(){float x=pow(max(0.,sin(a.x*3.14159)),3.);gl_FragColor=vec4(.21,.71,1.,x*pow(1.-a.y,2.)*intensity);}`,
    });
    mesh(b, geo, m, 0, 10.5, 0);
    let light = lens(scene, x, y, z);
    return (t) => {
      let u = E((t - 1.5) / 1.85);
      b.rotation.z =
        side * (0.38 + 0.19 * sin(t * 1.72 + j * 0.097) + 0.148 * (Math.floor(j / 2) - 2.5));
      m.uniforms.intensity.value = u * (0.38 + 0.77 * cl(cos(j + t * 3)) ** 5);
      light.scale.setScalar(u * (0.48 + 0.25 * sin(t * 3 + j)));
    };
  });
  const stream = repeat(3, (i) => {
    const geo = new T.PlaneGeometry(0.071, 0.235);
    let mat = [silver.clone(), blue.clone(), ice.clone()][i];
    mat.side = T.DoubleSide;
    const count = 375,
      b = add(scene, new T.InstancedMesh(geo, mat, count)),
      d = new T.Object3D();
    b.frustumCulled = false;
    const conf = repeat(count, (j) => [random(), random(), random(), random(), random(), random()]);
    return (t) => {
      conf.forEach(([a, b1, c, h, k, f], j) => {
        let side = j % 2 ? -1 : 1,
          age = t - 3.04 - a * 1.18 - (j % 3 === 1 ? 3.16 : 0);
        let x = side * (5.3 - age * (0.45 + 2.34 * b1)) + sin(age * 4 + 31 * h) * 0.51;
        let y = -3.9 + age * (10 + c * 6.5) - 4.32 * age * age;
        if (age > 1.78) {
          let dt = age - 1.78;
          y += 3.83 * dt * dt - dt * 0.68;
        }
        let z = -4 + 11.4 * h + age * 0.23;
        if (Math.abs(x) < 2.6 && z > 0) z -= 4 * E((2.6 - Math.abs(x)) / 1.45);
        d.position.set(x, y, z);
        d.rotation.set(age * (4 + f * 7) + a * 67, b1 * 71 + age * 3, k * 76 + sin(age * 4) * 2);
        d.scale.setScalar(age > 0 && y > -4 ? 0.59 + 1.32 * k : 0);
        d.updateMatrix();
        b.setMatrixAt(j, d.matrix);
      });
      b.instanceMatrix.needsUpdate = true;
    };
  });
  const ui = group(cam, 0, 0, -2);
  ui.scale.setScalar((2 * 2 * Math.tan(PI / 8) * W) / H / 10);
  const upper = group(ui),
    lower = group(ui);
  const mask = paint(512, 512, (g, w, h) => {
    let grad = g.createLinearGradient(0, 0, 0, h);
    for (let [k, a] of [
      [0, 1],
      [0.43, 0.96],
      [0.65, 0.76],
      [1, 0],
    ])
      grad.addColorStop(k, 'rgba(0,6,22,' + a + ')');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  function fade(p, y, rot) {
    let m = new T.MeshBasicMaterial({ map: mask, transparent: true, depthWrite: false });
    let q = mesh(p, new T.PlaneGeometry(16, 6.2), m, 0, y, -0.51);
    q.rotation.z = rot;
    q.renderOrder = 8;
    return m;
  }
  const shade1 = fade(upper, 6.86, 0),
    shade2 = fade(lower, -6.69, PI);
  const name = type(upper, 'TOURNAMENT', 6.93, 0, 6.08, 0.49, polar, true, 0.217, 0);
  const main = type(upper, 'CHAMPION', 5.77, 0, 8.52, 1.215, alloy, false, 0.136, 0);
  const event = type(lower, input.name, -4.94, 0, 6.86, 0.427, polar, true, 0.167, 0);
  const prize = type(lower, input.prize, -6.05, 0, 4.98, 1.09, alloy, false, 0.099, 0);
  const unit = type(lower, input.unit, -7.49, 0, 4.15, 0.366, alloy, true, 0.15, 0);
  const fins = [];
  for (let i of [-1, 1])
    for (let j = 0; j < 3; j++) {
      let b = box(upper, [polar, laser, ice][j], i * (3.43 + 0.29 * j), 6.93, 0, 0.133, 0.49, 0.04);
      b.rotation.z = -0.29;
      fins.push(b);
      let q = box(
        lower,
        [ice, laser, polar][j],
        i * (3.09 + 0.29 * j),
        -6.23,
        0,
        0.14,
        0.89,
        0.048
      );
      q.rotation.z = -0.29;
      fins.push(q);
    }
  const uprights = repeat(8, (i, a) => {
    let side = i % 2 ? 1 : -1,
      geo = new T.PlaneGeometry(0.058, 1, 1, 48),
      pos = geo.attributes.position;
    let m = (i < 4 ? silver : ice).clone();
    m.side = T.DoubleSide;
    let o = mesh(scene, geo, m);
    o.frustumCulled = false;
    return (t) => {
      let u = (t - 3.08 - (i % 4) * 0.135 - (i > 3 ? 3.25 : 0)) / 4.4;
      o.visible = u > 0 && u < 1;
      if (!o.visible) return;
      for (let k = 0; k < 49; k++) {
        let f = k / 48,
          q = u - 0.122 * f,
          b = a + q * 19 + f * 9,
          d = side * (5.16 - 4.54 * q + 0.39 * cos(b)),
          h = -4 + q * (55 + 3 * cos(i)) - q * q * 56 + 0.28 * sin(b),
          z = -1.58 + 0.54 * sin(b * 1.6) + 1.23 * cos(a);
        for (let j = 0; j < 2; j++)
          pos.setXYZ(
            k * 2 + j,
            d + (j - 0.5) * 0.098 * cos(b * 1.51),
            Math.max(-4.23, h),
            z + (j - 0.5) * 0.098 * sin(b * 1.51)
          );
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
    };
  });
  const impact = soft(scene, 0, 1.3, -2, 34, 19, 0x5bbaff, 0);
  const flash = lens(ui, 0, 5.05, 0.45);
  function draw(t) {
    time.value = t;
    uprights.forEach((f) => f(t));
    impact.material.opacity =
      0.09 + 1.85 * exp(-(((t - 3.11) / 0.134) ** 2)) + 0.82 * exp(-(((t - 5.64) / 0.164) ** 2));
    let intro = E(t / 2.98),
      swing = E((t - 2.82) / 2.6),
      close = E((t - 5.34) / 2.1),
      settle = E((t - 7.45) / 3.54);
    let dist = 5.23 + 14.71 * intro + 1.02 * swing - 1.53 * close + 1.26 * settle;
    let angle = -1.04 + 1.34 * intro - 0.53 * swing + 0.336 * close - 0.104 * settle;
    cam.position.set(
      dist * sin(angle),
      3.41 - 4.97 * intro + 3.36 * swing - 2.38 * close + 1.35 * settle,
      dist * cos(angle)
    );
    cam.lookAt(0, 1.29 * (1 - intro) + 0.08 * intro, 0);
    cam.rotateZ(-0.153 * (1 - intro) + 0.023 * sin(t * 1.59) * (1 - settle));
    award.rotation.y =
      -0.42 +
      0.71 * intro -
      0.57 * swing +
      0.45 * close -
      0.17 * settle +
      0.09 * sin(t * 2.19) * (1 - settle);
    award.position.y = -0.11 * (1 - intro);
    zone.rotation.y = 0.085 * t;
    screen.offset.x = 0.048 * t;
    scene.environmentRotation.y = 0.67 * t;
    scene.environmentRotation.x = 0.12 * sin(t * 1.28);
    fill.position.set(4.9 * cos(t * 1.81), 3 * sin(t * 2.44), 4.6);
    glints.forEach((b, i) => b.scale.setScalar(0.02 + 0.76 * cl(cos(t * 3.19 + i * 1.9)) ** 16));
    beams.forEach((f) => f(t));
    flashes.forEach((b, i) => (b.material.opacity = 0.04 + cl(sin(t * 5 + i * 4.62)) ** 65));
    stream.forEach((f) => f(t));
    fans.forEach((f) => f(t));
    const titleTime = (Math.floor(t * 30 + 0.00001) + 0.5) / 30;
    let u = ease((titleTime - 2.41) / 0.735),
      v = ease((titleTime - 2.86) / 0.61),
      f = E((t - 4.57) / 0.8),
      p = ease((t - 5.21) / 0.57);
    upper.visible = u > 0;
    name.position.x = -17 * (1 - u);
    main.position.x = 17 * (1 - v);
    main.rotation.x = -0.28 * (1 - v);
    upper.position.y = (1 - u) * 2;
    shade1.opacity = u;
    lower.visible = f > 0;
    event.position.y = -4.94 - 5 * (1 - f);
    prize.position.y = -6.27 - 6 * (1 - p);
    unit.position.y = -7.43 - 4 * (1 - E((t - 5.48) / 0.51));
    shade2.opacity = f;
    fins.forEach((b, j) => (b.scale.y = j % 2 ? p : E((t - 2.95) / 0.34)));
    flash.position.x = -4.4 + 8.8 * E((t - 3.06) / 1.19);
    flash.scale.setScalar(0.61 * sin(PI * cl((t - 3.06) / 1.19)));
    r.render(scene, cam);
  }

  return { draw, canvas: r.domElement, renderer: r, scene: scene };
}
