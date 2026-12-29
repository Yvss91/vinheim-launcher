import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { LoreView } from '../../../shared/contracts'

/**
 * Vinheim en 3D, meme ile que le site (vinheim-admin, src/site/components/Island3D.tsx) : l'Ouest en automne, l'Est
 * sous la neige, une mer qui bouge. Ici la camera va au plan du chapitre de lore ouvert, et l'ile se decale vers le
 * haut pour laisser la place au texte. Sans WebGL, l'image du conteneur reste affichee.
 */

const CITIES = [
  { name: 'Frelsvík', side: 'Terre de feu', pos: [-6.6, 0, 1.2] as const },
  { name: 'Ravnholm', side: 'Terre de feu', pos: [-3.2, 0, -2.6] as const },
  { name: 'Skarvik', side: 'Terre de glace', pos: [4.6, 0, -1.2] as const },
  { name: 'Tingnes', side: 'Assemblée', pos: [0.3, 0, 2.6] as const },
]

function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeNoise(seed: number) {
  const rand = rng(seed)
  const perm = new Uint8Array(512)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const keep = p[i]!
    p[i] = p[j]!
    p[j] = keep
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]!
  const grad = (h: number, x: number, y: number) => ((h & 1 ? -x : x) + (h & 2 ? -y : y)) * (h & 4 ? 0.5 : 1)
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  const noise = (x: number, y: number) => {
    const X = Math.floor(x) & 255
    const Y = Math.floor(y) & 255
    x -= Math.floor(x)
    y -= Math.floor(y)
    const u = fade(x)
    const v = fade(y)
    const a = perm[X]! + Y
    const b = perm[X + 1]! + Y
    const l1 = grad(perm[a]!, x, y) + u * (grad(perm[b]!, x - 1, y) - grad(perm[a]!, x, y))
    const l2 = grad(perm[a + 1]!, x, y - 1) + u * (grad(perm[b + 1]!, x - 1, y - 1) - grad(perm[a + 1]!, x, y - 1))
    return l1 + v * (l2 - l1)
  }
  return (x: number, y: number, oct = 5) => {
    let s = 0
    let amp = 0.5
    let f = 1
    for (let i = 0; i < oct; i++) {
      s += amp * noise(x * f, y * f)
      f *= 2.02
      amp *= 0.5
    }
    return s
  }
}

export default function Island3D({ view }: { view: LoreView | string }): React.JSX.Element {
  const viewRef = useRef(view)
  viewRef.current = view
  const host = useRef<HTMLDivElement>(null)
  const labels = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    const el = host.current
    if (!el) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const mobile = false
    let renderer: THREE.WebGLRenderer
      try {
        renderer = new THREE.WebGLRenderer({ antialias: !mobile, powerPreference: 'low-power' })
      } catch {
        return
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 1.75))
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.05
      renderer.shadowMap.enabled = !mobile
      renderer.shadowMap.type = THREE.PCFSoftShadowMap
      el.appendChild(renderer.domElement)

      const scene = new THREE.Scene()
      const HORIZON = new THREE.Color('#b9c6c8')
      scene.fog = new THREE.Fog(HORIZON, 20, 80)

      // Ciel : degrade de fin de journee sur une sphere
      const skyGeo = new THREE.SphereGeometry(120, 32, 16)
      const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: { top: { value: new THREE.Color('#3d4c56') }, mid: { value: new THREE.Color('#7f97a3') }, bottom: { value: HORIZON } },
        vertexShader: 'varying vec3 vP;void main(){vP=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader:
          'uniform vec3 top;uniform vec3 mid;uniform vec3 bottom;varying vec3 vP;void main(){float h=vP.y;vec3 c=mix(bottom,mid,smoothstep(-.05,.32,h));c=mix(c,top,smoothstep(.3,.8,h));gl_FragColor=vec4(c,1.);}',
      })
      scene.add(new THREE.Mesh(skyGeo, skyMat))

      const camera = new THREE.PerspectiveCamera(mobile ? 50 : 38, 1, 0.1, 300)

      // Lumieres : soleil bas et chaud a l'ouest, ciel froid
      scene.add(new THREE.HemisphereLight('#d6e2e6', '#4a4038', 1.3))
      const sun = new THREE.DirectionalLight('#ffe2b8', 2.4)
      sun.position.set(-18, 14, 10)
      sun.castShadow = !mobile
      sun.shadow.mapSize.set(2048, 2048)
      const sc = sun.shadow.camera
      sc.left = -14
      sc.right = 14
      sc.top = 14
      sc.bottom = -14
      sc.near = 1
      sc.far = 60
      sun.shadow.bias = -0.0008
      scene.add(sun)

      // ---------------------------------------------------------------- Terrain
      const fbm = makeNoise(1018)
      const SIZE = 22
      const SEG = mobile ? 90 : 140
      const height = (x: number, z: number) => {
        const ex = x / 10.5
        const ez = z / 6.6
        const coast = fbm(x * 0.18 + 3, z * 0.18 - 7, 3) * 0.55
        const d = Math.sqrt(ex * ex + ez * ez) + coast * 0.35
        const mask = Math.max(0, 1 - Math.pow(d, 2.2))
        const east = THREE.MathUtils.smoothstep(x, -1, 4)
        const ridges = Math.abs(fbm(x * 0.32, z * 0.32, 5)) * 2.6
        const hills = (fbm(x * 0.25 + 10, z * 0.25, 4) + 0.5) * 0.9
        const h = mask * (0.35 + hills * (1 - east) * 1.1 + (ridges * 2.4 + 0.6) * east)
        return h - 0.32
      }
      const terrainGeo = new THREE.PlaneGeometry(SIZE, SIZE * 0.72, SEG, Math.round(SEG * 0.72))
      terrainGeo.rotateX(-Math.PI / 2)
      const tp = terrainGeo.attributes.position!
      for (let i = 0; i < tp.count; i++) tp.setY(i, height(tp.getX(i), tp.getZ(i)))
      const terrain = terrainGeo.toNonIndexed()
      terrain.computeVertexNormals()
      const colors: number[] = []
      const c = new THREE.Color()
      const P = terrain.attributes.position!
      const N = terrain.attributes.normal!
      const AUTUMN = ['#c8662b', '#d98b35', '#b04a22', '#e2a447', '#9c5a2a'].map((h) => new THREE.Color(h))
      for (let i = 0; i < P.count; i += 3) {
        const x = (P.getX(i) + P.getX(i + 1) + P.getX(i + 2)) / 3
        const y = (P.getY(i) + P.getY(i + 1) + P.getY(i + 2)) / 3
        const z = (P.getZ(i) + P.getZ(i + 1) + P.getZ(i + 2)) / 3
        const slope = 1 - N.getY(i)
        const east = THREE.MathUtils.smoothstep(x + fbm(x * 0.4, z * 0.4, 2) * 2, -0.5, 1.5)
        if (y < 0.06) c.set('#d8c49a')
        else if (east > 0.5) {
          if (y > 1.3 - slope * 0.6 || slope < 0.18) c.set(slope > 0.45 ? '#b9c6cf' : '#f4f8fb')
          else c.set(slope > 0.35 ? '#5f6d78' : '#8a99a4')
        } else {
          const k = Math.abs(fbm(x * 0.9, z * 0.9, 2)) * 9
          c.copy(AUTUMN[Math.floor(k) % AUTUMN.length]!)
          if (slope > 0.4) c.lerp(new THREE.Color('#7a6552'), 0.6)
        }
        for (let k = 0; k < 3; k++) colors.push(c.r, c.g, c.b)
      }
      terrain.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      const land = new THREE.Mesh(terrain, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 }))
      land.castShadow = true
      land.receiveShadow = true
      const world = new THREE.Group()
      world.add(land)

      // ---------------------------------------------------------------- Arbres (ouest) et pins (est)
      const rand = rng(77)
      const treeGeo = new THREE.ConeGeometry(0.16, 0.5, 5)
      treeGeo.translate(0, 0.25, 0)
      const pineGeo = new THREE.ConeGeometry(0.12, 0.55, 4)
      pineGeo.translate(0, 0.27, 0)
      const mkTrees = (geo: THREE.ConeGeometry, count: number, pick: (x: number, z: number, y: number) => boolean, palette: string[]) => {
        const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.85 }), count)
        const m = new THREE.Matrix4()
        const q = new THREE.Quaternion()
        const s = new THREE.Vector3()
        const col = new THREE.Color()
        let n = 0
        for (let tries = 0; tries < count * 30 && n < count; tries++) {
          const x = (rand() - 0.5) * SIZE * 0.9
          const z = (rand() - 0.5) * SIZE * 0.6
          const y = height(x, z)
          if (!pick(x, z, y)) continue
          const k = 0.7 + rand() * 0.8
          s.set(k, k * (0.8 + rand() * 0.5), k)
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI)
          m.compose(new THREE.Vector3(x, y - 0.02, z), q, s)
          mesh.setMatrixAt(n, m)
          mesh.setColorAt(n, col.set(palette[Math.floor(rand() * palette.length)]!))
          n++
        }
        mesh.count = n
        mesh.castShadow = true
        return mesh
      }
      world.add(mkTrees(treeGeo, mobile ? 260 : 520, (x, z, y) => x < -0.6 && y > 0.12 && y < 1.4, ['#e0832f', '#c9561f', '#f0b04a', '#a8401c', '#d96f2a']))
      world.add(mkTrees(pineGeo, mobile ? 160 : 320, (x, z, y) => x > 0.8 && y > 0.1 && y < 1.1, ['#2f4a44', '#3b5a52', '#294039']))

      // ---------------------------------------------------------------- Ilots sans maitre
      const isleGeo = new THREE.IcosahedronGeometry(1, 1)
      const ip = isleGeo.attributes.position!
      for (let i = 0; i < ip.count; i++) {
        const y = ip.getY(i)
        ip.setY(i, y > 0 ? y * 0.45 : y * 0.2)
      }
      isleGeo.computeVertexNormals()
      const isles = new THREE.InstancedMesh(isleGeo, new THREE.MeshStandardMaterial({ color: '#8d8a7c', flatShading: true, roughness: 0.95 }), 15)
      const im = new THREE.Matrix4()
      for (let i = 0; i < 15; i++) {
        const a = (i / 15) * Math.PI * 2 + (rand() - 0.5) * 0.25
        const r = 1 + rand() * 0.25
        const s = 0.35 + rand() * 0.6
        im.compose(
          new THREE.Vector3(Math.cos(a) * 12.8 * r, -0.12, Math.sin(a) * 8.6 * r),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6),
          new THREE.Vector3(s * (1 + rand()), s * (0.8 + rand() * 0.8), s),
        )
        isles.setMatrixAt(i, im)
        isles.setColorAt(i, new THREE.Color(i % 3 ? '#9a9483' : '#c08a4a'))
      }
      isles.castShadow = true
      isles.receiveShadow = true
      world.add(isles)

      // ---------------------------------------------------------------- Mer low-poly qui ondule
      const seaGeo = new THREE.PlaneGeometry(240, 240, mobile ? 60 : 110, mobile ? 60 : 110)
      seaGeo.rotateX(-Math.PI / 2)
      // Les vagues sont calculees par la carte graphique (vertex shader), plus par le processeur a chaque image 
      // l'eclairage facette (flatShading) se deduit tout seul de la surface deplacee.
      const uTime = { value: 0 }
      const seaMat = new THREE.MeshStandardMaterial({ color: '#3c6b78', flatShading: true, roughness: 0.28, metalness: 0.15, transparent: true, opacity: 0.92 })
      seaMat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = uTime
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uTime;')
          .replace(
            '#include <begin_vertex>',
            'vec3 transformed = vec3(position);\ntransformed.y += sin(position.x * 0.45 + uTime * 0.9) * 0.08 + cos(position.z * 0.5 + uTime * 0.7) * 0.08 - 0.05;',
          )
      }
      const sea = new THREE.Mesh(seaGeo, seaMat)
      sea.receiveShadow = true
      world.add(sea)

      // ---------------------------------------------------------------- Neige sur l'est
      const flakes = mobile ? 300 : 700
      const snowPos = new Float32Array(flakes * 3)
      for (let i = 0; i < flakes; i++) {
        snowPos[i * 3] = 1 + rand() * 10
        snowPos[i * 3 + 1] = rand() * 6
        snowPos[i * 3 + 2] = (rand() - 0.5) * 12
      }
      const snowGeo = new THREE.BufferGeometry()
      snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3))
      const snowMat = new THREE.PointsMaterial({ color: '#ffffff', size: 0.06, transparent: true, opacity: 0.85, depthWrite: false })
      snowMat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = uTime
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uTime;')
          .replace(
            '#include <begin_vertex>',
            'vec3 transformed = vec3(position);\ntransformed.y = mod(position.y - uTime * 0.72, 6.0);\ntransformed.x += sin(uTime * 0.8 + position.z * 3.0) * 0.12;',
          )
      }
      const snow = new THREE.Points(snowGeo, snowMat)
      snow.frustumCulled = false
      world.add(snow)

      scene.add(world)
      // L'ile, le soleil et les arbres ne bougent pas : les ombres se calculent une fois, pas a chaque image
      renderer.shadowMap.autoUpdate = false
      renderer.shadowMap.needsUpdate = true

      // ---------------------------------------------------------------- Boucle
      const anchors = CITIES.map((ct) => new THREE.Vector3(ct.pos[0], height(ct.pos[0], ct.pos[2]) + 0.35, ct.pos[2]))
      const v = new THREE.Vector3()
      const mouse = { x: 0, y: 0, tx: 0, ty: 0 }
      const onMove = (e: PointerEvent) => {
        mouse.tx = (e.clientX / window.innerWidth) * 2 - 1
        mouse.ty = (e.clientY / window.innerHeight) * 2 - 1
      }
      window.addEventListener('pointermove', onMove, { passive: true })

      let W = el.clientWidth
      let H = el.clientHeight
      const resize = () => {
        W = el.clientWidth
        H = el.clientHeight
        renderer.setSize(W, H, false)
        camera.aspect = W / Math.max(H, 1)
        // L'ile au-dessus du texte
        camera.setViewOffset(W, H, 0, H * 0.23, W, H)
      }
      resize()
      const ro = new ResizeObserver(resize)
      ro.observe(el)
      // ---------------------------------------------------------------- Visite guidee
      // Un plan de camera par chapitre ; la camera rejoint la cible avec un amortissement : un vol fluide.
      type Shot = { pos: [number, number, number]; look: [number, number, number] }
      const SHOTS: Record<string, Shot> = {
        west: { pos: [-15, 6.5, 9.5], look: [-4.2, 1.2, -0.6] },
        east: { pos: [14.5, 8, 8.5], look: [4.4, 1.6, -1] },
        tingnes: { pos: [1.5, 4.4, 11.5], look: [0.3, 0.9, 2.4] },
        // Une Cite de pres
        Frelsvík: { pos: [-12.6, 4.4, 8.4], look: [-6.6, 0.8, 1.2] },
        Ravnholm: { pos: [-8.6, 5.6, 5.2], look: [-3.2, 1, -2.6] },
        Skarvik: { pos: [9.8, 6, 6.4], look: [4.6, 1.2, -1.2] },
        Tingnes: { pos: [1.5, 4.4, 11.5], look: [0.3, 0.9, 2.4] },
      }
      // Etiquettes visibles par plan (index dans CITIES)
      const SEEN: Record<string, number[]> = { overview: [0, 1, 2, 3], west: [0, 1], east: [2], tingnes: [3], Frelsvík: [0], Ravnholm: [1], Skarvik: [2], Tingnes: [3] }
      const camPos = new THREE.Vector3()
      const camLook = new THREE.Vector3()
      const tgtPos = new THREE.Vector3()
      const tgtLook = new THREE.Vector3()
      const shotOf = (name: string, t: number, intro: number, outPos: THREE.Vector3, outLook: THREE.Vector3) => {
        if (name === 'overview' || !SHOTS[name]) {
          // Vue d'ensemble : orbite lente ; a l'arrivee, la camera descend des nuages (ease-out)
          const angle = t * 0.035 + mouse.x * 0.25 + 0.5
          const dist = (mobile ? 30 : 18) + (1 - intro) * 22
          const elev = 7 + (1 - intro) * 16 + mouse.y * 1.2
          outPos.set(Math.sin(angle) * dist, elev, Math.cos(angle) * dist)
          outLook.set(0, (mobile ? 6 : 3.4) + (1 - intro) * 3, 0)
          return
        }
        const sh = SHOTS[name]
        const k = mobile ? 1.35 : 1
        outPos.set(sh.pos[0] * k + mouse.x * 0.6, sh.pos[1] * k + mouse.y * 0.4, sh.pos[2] * k)
        outLook.set(sh.look[0], sh.look[1] + (mobile ? 1.6 : 0), sh.look[2])
      }

      const clock = new THREE.Clock()
      let raf = 0
      let introT = 0
      let first = true
      let last = 0
      const seen = CITIES.map(() => 0)
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame)
        // 40 images par seconde au plus : le launcher ne doit pas prendre la carte graphique au jeu
        if (document.hidden || now - last < 24) return
        last = now
        // Mouvement reduit : pas d'orbite, pas d'arrivee, plans sans vol
        const t = reduce ? 0 : clock.getElapsedTime()
        introT = reduce ? 1 : Math.min(1, t / 2.5)
        const intro = 1 - Math.pow(1 - introT, 3)
        mouse.x += (mouse.tx - mouse.x) * 0.04
        mouse.y += (mouse.ty - mouse.y) * 0.04

        const name = viewRef.current
        shotOf(name, t, intro, tgtPos, tgtLook)
        if (first) {
          camPos.copy(tgtPos)
          camLook.copy(tgtLook)
          first = false
        }
        const damp = reduce ? 1 : 0.07
        camPos.lerp(tgtPos, damp)
        camLook.lerp(tgtLook, damp)
        camera.position.copy(camPos)
        camera.lookAt(camLook)

        uTime.value = t
        renderer.render(scene, camera)

        // Etiquettes : seulement les lieux du plan en cours
        anchors.forEach((pt, i) => {
          const lab = labels.current[i]
          if (!lab) return
          v.copy(pt).project(camera)
          seen[i] = seen[i]! + ((SEEN[name]!.includes(i) ? 1 : 0) - seen[i]!) * (reduce ? 1 : 0.08)
          lab.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * W}px, ${((1 - v.y) / 2) * H}px)`
          lab.style.opacity = v.z > 1 ? '0' : String(Math.min(1, intro * 1.3) * seen[i]!)
        })
      }
      raf = requestAnimationFrame(frame)
      el.dataset.ready = ''

      return () => {
        cancelAnimationFrame(raf)
        ro.disconnect()
        window.removeEventListener('pointermove', onMove)
        scene.traverse((o) => {
          const m = o as unknown as { geometry?: { dispose: () => void }; material?: { dispose: () => void } }
          m.geometry?.dispose()
          m.material?.dispose()
        })
        renderer.dispose()
        renderer.domElement.remove()
      }
  }, [])

  return (
    <div ref={host} className="isle" aria-hidden="true">
      {CITIES.map((ct, i) => (
        <div key={ct.name} ref={(d) => { labels.current[i] = d }} className="lab">
          {ct.name}
          <small>{ct.side}</small>
        </div>
      ))}
    </div>
  )
}
