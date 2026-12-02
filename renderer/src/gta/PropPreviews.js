// PropPreviews — thumbnails of GTA V props rendered from the real game models.
// vf-gtatex `model` extracts the prop's high-LOD mesh (+ textures embedded in the model) to JSON; we
// build it in three.js, texture it (embedded PNGs, else the GTA texture catalog by name) and render
// a 3/4 view. Thumbnails are cached in memory and as PNGs next to the model JSON.
import * as THREE from 'three';

const b64ToBytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
const f32 = (b64) => new Float32Array(b64ToBytes(b64).buffer);
const u16 = (b64) => new Uint16Array(b64ToBytes(b64).buffer);

export class PropPreviews {
  constructor(app) {
    this.app = app;
    this.mem = new Map();      // `${name}|${size}` -> data URL
    this.failed = new Map();   // name -> error message
    this.inflight = new Map();
  }

  get gt() { return this.app.gtaTextures; }
  get native() { return this.app.native.gtatex; }
  /** Previews need the converter (v1.2+ with `model`) and a linked game. */
  available() { return !!(this.native?.model && this.gt?.toolOk && this.gt?.gameDir); }

  async thumbnail(name, size = 160) {
    const key = `${name}|${size}`;
    if (this.mem.has(key)) return this.mem.get(key);
    if (this.failed.has(name)) throw new Error(this.failed.get(name));
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = (async () => {
      try {
        const r = await this.native.model(this.gt.gameDir, this.gt.toolPath, { name });
        const pngPath = r.file.replace(/\.json$/i, `_${size}.png`);
        if (await this.app.native.exists(pngPath)) {
          const url = 'data:image/png;base64,' + (await this.app.native.readFile(pngPath, 'base64'));
          this.mem.set(key, url);
          return url;
        }
        const doc = JSON.parse(await this.app.native.readFile(r.file, 'utf8'));
        const obj = await this.build(doc, size > 200);
        const url = this.app.viewport.renderObjectPreview(obj, size);
        disposeTree(obj);
        this.mem.set(key, url);
        this.app.native.writeFile(pngPath, url.split(',')[1], 'base64').catch(() => {});
        return url;
      } catch (e) {
        const msg = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        this.failed.set(name, msg);
        throw new Error(msg);
      } finally { this.inflight.delete(key); }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** model JSON -> THREE.Group (Y-up). hiRes: use full-size catalog textures instead of thumbnails. */
  async build(doc, hiRes = false) {
    const group = new THREE.Group();
    const texCache = new Map();
    const loader = new THREE.TextureLoader();
    const textureFor = async (name) => {
      if (!name) return null;
      const k = name.toLowerCase();
      if (texCache.has(k)) return texCache.get(k);
      let url = null;
      const emb = doc.textures?.[name] || Object.entries(doc.textures || {}).find(([n]) => n.toLowerCase() === k)?.[1];
      if (emb?.png) url = 'data:image/png;base64,' + emb.png;
      else {
        const entry = this.gt?.entries?.().find((x) => x._name === k);
        if (entry) url = await (hiRes ? this.gt.preview(entry) : this.gt.thumbnail(entry)).catch(() => null);
      }
      let tex = null;
      if (url) {
        tex = await loader.loadAsync(url).catch(() => null);
        if (tex) { tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; } // GTA UVs are DirectX-style
      }
      texCache.set(k, tex);
      return tex;
    };
    for (const m of doc.meshes || []) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(f32(m.pos), 3));
      if (m.nrm) g.setAttribute('normal', new THREE.BufferAttribute(f32(m.nrm), 3));
      if (m.uv) g.setAttribute('uv', new THREE.BufferAttribute(f32(m.uv), 2));
      g.setIndex(new THREE.BufferAttribute(u16(m.idx), 1));
      if (!m.nrm) g.computeVertexNormals();
      const map = await textureFor(m.texture);
      const glass = /glass|decal|alpha|cutout/i.test(m.shader || '');
      const mat = new THREE.MeshStandardMaterial({ color: map ? 0xffffff : 0xb8b8b8, map, roughness: 0.75, metalness: 0.05, side: THREE.DoubleSide, transparent: glass, opacity: glass ? 0.6 : 1, alphaTest: map ? 0.05 : 0 });
      group.add(new THREE.Mesh(g, mat));
    }
    group.rotation.x = -Math.PI / 2; // GTA Z-up -> Y-up
    group.updateMatrixWorld(true);
    return group;
  }
}

function disposeTree(o) {
  o.traverse((c) => {
    c.geometry?.dispose?.();
    if (c.material) { c.material.map?.dispose?.(); c.material.dispose?.(); }
  });
}
