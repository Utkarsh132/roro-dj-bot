import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { scheduleVisualFrames } from "./visualActivity";

export type ScenePalette = { accent: string; accent2: string; dark: boolean };
type SceneProps = { analyser: AnalyserNode | null; playing: boolean; palette: ScenePalette; active: boolean };

const BARS = 48;
const FPS_CAP = 30;

function Orb({ analyser, playing, palette, active }: SceneProps) {
  const group = useRef<THREE.Group>(null);
  const core = useRef<THREE.Mesh>(null);
  const bars = useRef<THREE.InstancedMesh>(null);
  const data = useMemo(() => new Uint8Array(64), []);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const invalidate = useThree(state => state.invalidate);

  useEffect(() => scheduleVisualFrames(active, playing, invalidate, FPS_CAP), [invalidate, playing, palette, active]);

  useFrame(state => {
    if (!active) return;
    const t = state.clock.elapsedTime;
    let bass = 0;
    if (analyser && playing) {
      analyser.getByteFrequencyData(data);
      for (let i = 0; i < 6; i++) bass += data[i];
      bass /= 6 * 255;
    } else {
      data.fill(0);
    }
    const level = Math.max(bass, 0.05 + 0.025 * Math.sin(t * 1.6));
    if (core.current) {
      core.current.scale.setScalar(1 + level * 0.6);
      core.current.rotation.y = t * 0.25;
      core.current.rotation.x = t * 0.12;
    }
    if (group.current) {
      group.current.rotation.y += (state.pointer.x * 0.5 - group.current.rotation.y) * 0.05;
      group.current.rotation.x += (-state.pointer.y * 0.3 - group.current.rotation.x) * 0.05;
    }
    if (bars.current) {
      for (let i = 0; i < BARS; i++) {
        const a = (i / BARS) * Math.PI * 2;
        const v = (data[Math.floor((i / BARS) * 48)] ?? 0) / 255;
        const h = 0.12 + v * 1.1 + (playing ? 0 : 0.05 * (1 + Math.sin(t * 2 + i)));
        dummy.position.set(Math.cos(a) * 1.9, Math.sin(a) * 1.9, 0);
        dummy.rotation.set(0, 0, a - Math.PI / 2);
        dummy.scale.set(1, h, 1);
        dummy.updateMatrix();
        bars.current.setMatrixAt(i, dummy.matrix);
      }
      bars.current.instanceMatrix.needsUpdate = true;
    }
  });

  const glow = palette.dark ? 0.6 : 0.18;
  return (
    <group ref={group}>
      <mesh ref={core}>
        <icosahedronGeometry args={[1, 3]} />
        <meshStandardMaterial color={palette.accent} emissive={palette.accent} emissiveIntensity={glow} roughness={0.3} metalness={0.6} wireframe />
      </mesh>
      <mesh scale={0.8}>
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial color={palette.accent2} emissive={palette.accent2} emissiveIntensity={glow * 0.5} transparent opacity={palette.dark ? 0.3 : 0.45} />
      </mesh>
      <instancedMesh ref={bars} args={[undefined, undefined, BARS]}>
        <boxGeometry args={[0.07, 1, 0.07]} />
        <meshStandardMaterial color={palette.accent2} emissive={palette.accent2} emissiveIntensity={glow} />
      </instancedMesh>
    </group>
  );
}

export default function Scene3D(props: SceneProps) {
  return (
    <Canvas frameloop="demand" dpr={[1, 1.5]} camera={{ position: [0, 0, 5.4], fov: 45 }} gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}>
      <ambientLight intensity={props.palette.dark ? 0.5 : 0.9} />
      <pointLight position={[3, 3, 4]} intensity={props.palette.dark ? 30 : 18} color={props.palette.accent} />
      <Orb {...props} />
    </Canvas>
  );
}
