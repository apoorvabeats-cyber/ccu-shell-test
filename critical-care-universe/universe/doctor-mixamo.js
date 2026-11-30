/* The two skinned doctors of the Teams scene (the senior doctor and the doctor with outstretched arms), as team-room avatars.
   Same interface as the five rig doctors in doctor-rig.js: createMixamoDoctor(T, gltf, { name, spec, noTag }, info) -> { group, tag, accent, key, sex,
   setMoving(0..1), setSeated(bool), setLook(rad), setLabel(name, spec), update(dt) }. The feet stand on y = 0, the figure faces +z.
   They are real skeleton models: walking plays the model's own walk clip, standing is a quiet idle (breath, slow look), sitting bends hips and knees.
   Visual only. */
import { nameTag, specInfo } from "./doctor-avatar.js?v=20261126m";

const STAND = 0.5, SEAT_HIP = 0.6;

/* a copy of a skinned model that has its own skeleton (a plain clone would share the original's bones) */
function cloneSkinned(T, src) {
  const clone = src.clone(true), byName = {};
  clone.traverse((o) => { if (o.isBone) byName[o.name] = o; });
  const from = [], to = [];
  src.traverse((o) => { if (o.isSkinnedMesh) from.push(o); }); clone.traverse((o) => { if (o.isSkinnedMesh) to.push(o); });
  to.forEach((m, i) => { const s = from[i]; m.skeleton = new T.Skeleton(s.skeleton.bones.map((b) => byName[b.name]), s.skeleton.boneInverses); m.bind(m.skeleton, s.bindMatrix); });
  return clone;
}

export function createMixamoDoctor(T, gltf, o, A) {
  const walker = !!A.walker, [specName, accent] = specInfo(o.spec);
  const g = new T.Group(), body = new T.Group(); g.add(body);
  const model = cloneSkinned(T, gltf.scene); body.add(model);
  model.traverse((x) => { if (x.isMesh) { x.frustumCulled = false; x.material.side = T.DoubleSide; x.material.emissive && x.material.emissive.setScalar(0); x.material.roughness = walker ? 0.8 : 0.78; if (walker) x.material.metalness = 0; } });
  const B = {}, base = {};
  const clip = (gltf.animations || []).find((c) => (walker ? /^walking$/i : /inplace/i).test(c.name)) || (gltf.animations || [])[0] || null;
  let mixer = null, act = null;
  if (clip) {                                                             /* the model's own walk (travel taken out): walking in place */
    const c = clip.clone(); c.tracks = c.tracks.filter((t) => !/Hips\.position$/.test(t.name));
    mixer = new T.AnimationMixer(model); act = mixer.clipAction(c); act.play(); act.setEffectiveWeight(walker ? 1 : 0); if (walker) act.time = STAND;
  }
  mixer && mixer.update(0); model.updateMatrixWorld(true);
  ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftArm", "RightArm", "LeftForeArm", "RightForeArm", "LeftUpLeg", "RightUpLeg", "LeftLeg", "RightLeg"].forEach((n) => {
    const b = model.getObjectByName("mixamorig" + n) || model.getObjectByName("mixamorig:" + n); if (!b) return;   /* (the loader drops the colon) */
    B[n] = b; base[n] = b.quaternion.clone();                              /* the standing pose these joints return to every frame */
  });
  const bx = new T.Box3().setFromObject(model), sz = bx.getSize(new T.Vector3()), c0 = bx.getCenter(new T.Vector3());
  model.position.set(-c0.x, -bx.min.y, -c0.z);
  const k = A.h / sz.y; body.scale.setScalar(k);
  const hips = B.Hips ? (B.Hips.getWorldPosition(new T.Vector3()).y - bx.min.y) * k : A.h * 0.53;     /* the hip joint's height above the floor */
  const tag = o.noTag ? null : nameTag(T, o.name || "Doctor", specName, accent); if (tag) { tag.position.y = A.h + 0.22; g.add(tag); }

  const X = new T.Vector3(1, 0, 0), dq = new T.Quaternion(), loc = new T.Quaternion(), e = new T.Euler(), q = new T.Quaternion(), pq = new T.Quaternion(), mq = new T.Quaternion();
  const turn = (n, ang) => {                                              /* a swing about the figure's own left-right axis, whichever way the figure faces */
    const b = B[n]; if (!b || !ang) return;
    b.parent.updateWorldMatrix(true, false); b.parent.getWorldQuaternion(pq); model.getWorldQuaternion(mq); pq.premultiply(mq.invert());
    dq.setFromAxisAngle(X, ang); loc.copy(pq).invert().multiply(dq).multiply(pq); b.quaternion.premultiply(loc);
  };
  const tw = (n, x, y, z, f) => { const b = B[n]; if (!b || f <= 0.001) return; e.set(x * f, y * f, z * f); q.setFromEuler(e); b.quaternion.multiply(q); };
  let t = Math.random() * 10, mv = 0, want = 0, seat = 0, seatWant = 0, look = 0, wt = 0;

  return {
    group: g, tag, accent, key: o.key, sex: A.sex,
    setMoving(v) { want = v; }, setLook(r) { look = Math.max(-0.1, Math.min(0.1, r * 0.18)); }, setSeated(v) { seatWant = v ? 1 : 0; },
    setLabel(name, specLabel) { if (!tag) return; const n = nameTag(T, name, specLabel, accent); tag.material.map.dispose(); tag.material.map = n.material.map; tag.material.needsUpdate = true; },
    update(dt) {
      t += dt; const f = Math.min(1, dt * 5);
      seat += (seatWant - seat) * f; mv += (want * (1 - seat) - mv) * Math.min(1, dt * 8);
      if (act) {
        if (walker) { if (mv > 0.05) { wt = (wt + dt * (0.8 + 0.9 * mv)) % clip.duration; act.time = wt; } else act.time = STAND; act.setEffectiveWeight(1); }
        else { act.setEffectiveWeight(mv); }
        mixer.update(walker ? 0 : dt);
      }
      const driven = act && mv > (walker ? 0.05 : 0.02);                    /* the walk clip is writing the pose */
      if (!driven) for (const n in B) B[n].quaternion.copy(base[n]);
      const idle = (1 - mv) * (1 - seat), b = Math.sin(t * 1.5);
      tw("Spine", 0.012 * b, 0, 0, idle); tw("Spine1", 0.012 * b, 0, 0, idle); tw("Spine2", 0.015 * b, Math.sin(t * 0.35) * 0.05, 0, idle);
      tw("Neck", 0, Math.sin(t * 0.42 + 1) * 0.1 + look, 0, idle); tw("Head", Math.sin(t * 0.5) * 0.02, Math.sin(t * 0.42 + 1) * 0.3 + look * 2, 0, idle);
      if (!walker) { tw("LeftArm", 0, 0, 0.05 + Math.sin(t * 0.9) * 0.025, idle); tw("RightArm", 0, 0, -0.05 - Math.sin(t * 0.9 + 1) * 0.025, idle); }
      if (seat > 0.001) {                                                   /* sitting: thighs forward, knees bent, forearms resting forward, the body lowered onto the seat */
        turn("LeftUpLeg", -1.42 * seat); turn("RightUpLeg", -1.42 * seat); turn("LeftLeg", 1.42 * seat); turn("RightLeg", 1.42 * seat);
        turn("LeftArm", -0.2 * seat); turn("RightArm", -0.2 * seat); turn("LeftForeArm", -0.5 * seat); turn("RightForeArm", -0.5 * seat); turn("Spine", -0.07 * seat);
      }
      body.position.y = -Math.max(0, hips - SEAT_HIP) * seat; body.position.z = -0.06 * seat;
    },
  };
}
