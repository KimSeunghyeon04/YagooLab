import type { Delivery } from "../src/pitches.ts";

// Synthetic constant-acceleration pitches. At 0.5 s, 10 ft/s² produces 1.25 ft of lateral movement.
export function syntheticPitches() {
  const straight = {
    x0: 0,
    y0: 50,
    z0: 3,
    vx0: 0,
    vy0: -100,
    vz0: 0,
    ax: 0,
    ay: 0,
    az: 0,
    crossPlateX: 0,
    crossPlateY: 0,
  };
  const a: Delivery = {
    gameDate: "2024-05-01",
    pitchType: "A",
    stance: "R",
    balls: 1,
    strikes: 2,
    speedKph: 110,
    eligible: true,
    calledStrike: true,
    csw: true,
    swing: false,
    whiff: false,
    inPlay: false,
    inZone: true,
    terminal: "strikeout",
    tracking: straight,
    zone: { bottomFeet: 2, topFeet: 4, halfWidthFeet: 1 },
  };
  const b: Delivery = {
    ...a,
    pitchType: "B",
    inZone: false,
    calledStrike: false,
    csw: false,
    terminal: null,
    tracking: { ...straight, ax: 10, crossPlateX: 1.25 },
  };
  const rows: Delivery[] = [
    a,
    {
      ...a,
      calledStrike: false,
      csw: false,
      swing: true,
      inPlay: true,
      terminal: "in_play_hit",
    },
    b,
    { ...b, swing: true, whiff: true, csw: true, terminal: "strikeout" },
    {
      ...a,
      pitchType: null,
      speedKph: null,
      tracking: null,
      inZone: null,
      eligible: false,
      calledStrike: false,
      csw: false,
      terminal: null,
    },
  ];
  const controls = Array.from({ length: 20 }, (_, i) => ({
    ...b,
    swing: i < 5,
  }));
  const policy = {
    planeYFeet: 0,
    reference: [-1, -0.5, 0.5, 1].map((ax) => ({
      ...straight,
      ax,
      crossPlateX: ax / 8,
    })),
    minControls: 20,
    clustering: {
      components: 2,
      parameters: {
        maxIterations: 100,
        initializations: 3,
        seed: 17,
        tolerance: 1e-5,
        regularization: 0.0001,
      },
    },
  };
  return { rows, controls, policy };
}
