(() => {
  'use strict';

  // The three tilted Gaussian peaks and quadratic intrinsic rewards from the GIFs.
  const peaks = [
    [-2.60, -1.05, 1.08, 1.49,  0.18, 0.78],
    [ 2.35,  0.60, 1.00, 1.58,  0.31, 1.24],
    [-1.52,  3.55, 1.62, 1.08, -0.35, 0.38]
  ];
  const centers = [[3.58, -0.42], [-2, 2], [2, 2], [-2, -2]];
  const initial = [-2, -3];
  const updates = 50;
  const add = ([x, y], [dx, dy], scale) => [x + scale * dx, y + scale * dy];
  const lerp = ([x, y], [u, v], t) => [x + t * (u - x), y + t * (v - y)];

  function landscape([x, y]) {
    let value = 0, gx = 0, gy = 0;
    for (const [cx, cy, sx, sy, tilt, amplitude] of peaks) {
      const dx = x - cx, dy = y - cy - tilt * dx;
      const w = amplitude * Math.exp(-0.5 * ((dx / sx) ** 2 + (dy / sy) ** 2));
      value += w;
      gx += w * (tilt * dy / sy ** 2 - dx / sx ** 2);
      gy -= w * dy / sy ** 2;
    }
    return { value, grad: [gx, gy] };
  }

  let optimum = [2.35, 0.60];
  for (let i = 0; i < 160; i++) optimum = add(optimum, landscape(optimum).grad, 0.55);

  function simulate({ n, k, sub, target_kl, pg }) {
    const rewards = centers.slice(0, k);
    const bestIndex = scores => scores.reduce((b, s, i) => s.value > scores[b].value ? i : b, 0);
    // Augmented PG fixes one reward by comparing J_ext at the intrinsic optima.
    const pgReward = bestIndex(rewards.map(landscape));
    // N steps of gradient ascent on -||theta - c||². The Jacobian is a^N I.
    const a = 1 - 2 * sub;
    const adapt = (theta, c, steps = n) => lerp(c, theta, a ** steps);
    function evaluate(theta) {
      const options = rewards.map(c => adapt(theta, c));
      const scores = options.map(landscape);
      const best = bestIndex(scores);
      return { point: options[best], best, ...scores[best] };
    }

    let meta = initial, augmented = initial, plain = initial;
    const history = [];
    for (let i = 0; i <= updates; i++) {
      const evaluation = evaluate(meta);
      history.push({ meta, evaluation, augmented, plain });
      if (i === updates) break;

      // At tau = 0 the best adapted option supplies the meta-gradient.
      // Bound the original 3.25 step by KL(N(old, I) || N(new, I)) = ||step||² / 2.
      const g = evaluation.grad.map(v => v * a ** n);
      const norm = Math.hypot(...g);
      if (norm >= 1e-4) {
        let scale = Math.min(3.25, Math.sqrt(2 * target_kl) / norm);
        // Backtrack if a large discrete step overshoots the peak.
        while (evaluate(add(meta, g, scale)).value < evaluation.value) scale *= 0.5;
        meta = add(meta, g, scale);
      }

      // For the selected reward, 0.5 * grad J_int = center - theta.
      augmented = add(lerp(augmented, rewards[pgReward], pg), landscape(augmented).grad, pg);
      plain = add(plain, landscape(plain).grad, pg);
    }
    return { rewards, pgReward, adapt, evaluate, history, n };
  }

  const lab = document.querySelector('.irpo-lab');
  const plots = Array.from(lab.querySelectorAll('canvas'), canvas => canvas.getContext('2d'));
  const scores = lab.querySelectorAll('.irpo-score span');
  const colors = ['#da301e', '#7741a9', '#cc187c', '#ba590e'];
  const blue = '#1146a2', green = '#008347', gold = '#ffd332';
  const width = 320, height = 250;
  const surface = document.createElement('canvas');
  surface.width = 3 * width;
  surface.height = 3 * height;
  for (const ctx of [...plots, surface.getContext('2d')]) {
    ctx.scale(3, 3);
    ctx.lineJoin = ctx.lineCap = 'round';
  }

  function stroke(ctx, points, color, size) {
    ctx.beginPath();
    for (const p of points) ctx.lineTo(...p);
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.stroke();
  }

  // Orthographic view of J_ext. Cache the shaded mesh shared by all panels.
  const cos = Math.cos(Math.PI / 10), sin = Math.sin(Math.PI / 10);
  const palette = [[135,158,175], [178,197,209], [220,228,230], [246,243,231], [255,249,222]];
  function shade(point) {
    const { value, grad: [gx, gy] } = landscape(point);
    const a = 2.58 * (gx * cos - gy * sin), b = 2.58 * (gx * sin + gy * cos);
    const light = 0.81 + 0.235 * (0.48 * a + 0.36 * b + 0.8) / Math.hypot(1, a, b);
    const t = value * 4 / 1.26, i = Math.floor(t);
    const rgb = palette[i].map((v, j) => Math.round(light * (v + (t - i) * (palette[i + 1][j] - v))));
    return 'rgb(' + rgb.join(',') + ')';
  }

  let project, bounds;
  function drawSurface(history) {
    // Keep the same camera for all methods. Widen the domain for long meta paths.
    const xs = history.map(h => h.meta[0]), ys = history.map(h => h.meta[1]);
    const left = Math.min(-4.8, Math.floor(Math.min(...xs) - 0.15));
    const right = Math.max(4.8, Math.ceil(Math.max(...xs) + 0.15));
    const front = Math.min(-5.7, Math.floor(Math.min(...ys) - 0.15));
    const back = Math.max(4, Math.ceil(Math.max(...ys) + 0.15));
    const key = [left, right, front, back].join();
    if (bounds === key) return;
    bounds = key;

    const x0 = left * cos - back * sin, x1 = right * cos - front * sin;
    const y0 = 0.62 * (left * sin + front * cos);
    const y1 = Math.max(4.2, 0.62 * (left * sin + back * cos) + 3.65);
    const scale = Math.min((width - 46) / (x1 - x0), (height - 44) / (y1 - y0));
    project = ([x, y], z = landscape([x, y]).value) => [
      width / 2 + scale * (x * cos - y * sin - (x0 + x1) / 2),
      height / 2 + scale * ((y0 + y1) / 2 - 0.62 * (x * sin + y * cos) - 2.58 * z)
    ];

    const ctx = surface.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    const nx = Math.ceil((right - left) / 0.32), ny = Math.ceil((back - front) / 0.32);
    const dx = (right - left) / (2 * nx), dy = (back - front) / (2 * ny);
    // Draw the farthest cells first so the near slopes occlude the far ones.
    const grid = Array.from({ length: 2 * ny + 1 }, (_, j) =>
      Array.from({ length: 2 * nx + 1 }, (_, i) => project([left + i * dx, front + j * dy])));
    for (let j = 2 * ny - 1; j >= 0; j--) {
      for (let i = 2 * nx - 1; i >= 0; i--) {
        const color = shade([left + (i + 0.5) * dx, front + (j + 0.5) * dy]);
        const p = grid[j][i], q = grid[j][i+1], r = grid[j+1][i+1], s = grid[j+1][i];
        stroke(ctx, [p, q, r, s, p], color, 0.45);
        ctx.fillStyle = color;
        ctx.fill();
        if (j % 2) stroke(ctx, [s, r], '#30435867', 0.55);
        if (i % 2) stroke(ctx, [q, r], '#30435867', 0.55);
      }
    }

    const base = (x, y) => project([x, y], -0.06);
    const axis = (p, q) => stroke(ctx, [p, q], '#607386', 0.55);
    function text([x, y], label, ox, oy) {
      ctx.fillStyle = '#27384c';
      ctx.textAlign = 'center';
      ctx.font = typeof label === 'number' ? '11px Times New Roman' : 'italic 13px Times New Roman';
      ctx.fillText(label, x + ox, y + oy);
    }
    axis(base(left, front), base(right, front));
    axis(base(right, front), base(right, back));
    for (let x = Math.ceil(left / 2) * 2; x < right; x += 2) text(base(x, front), x, 0, 11);
    for (let y = Math.ceil(front / 2) * 2; y <= back; y += 2) text(base(right, y), y, 9, 3);
    text(base((left + right) / 2, front), 'θ₁', 0, 24);
    text(base(right, 0), 'θ₂', 25, 5);
    const vertical = z => project([left - 0.18, back], z);
    axis(vertical(0), vertical(1.25));
    for (const z of [0, 0.5, 1]) text(vertical(z), z, -10, 4);
    text(vertical(1.25), 'J(θ)', 5, -5);
  }

  function marker(ctx, point, kind, color, radius) {
    const [x, y] = project(point);
    ctx.beginPath();
    if (kind === 'circle') ctx.arc(x, y, radius, 0, Math.PI * 2);
    else if (kind === 'square') ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
    else {
      const count = kind === 'star' ? 10 : 4;
      for (let i = 0; i < count; i++) {
        const angle = 2 * Math.PI * i / count;
        const r = (count === 10 && i % 2) ? 0.45 * radius : radius;
        ctx.lineTo(x + r * Math.sin(angle), y - r * Math.cos(angle));
      }
      ctx.closePath();
    }
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (color) {
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (kind === 'star' || !color) {
      ctx.strokeStyle = color ? '#162332' : green;
      ctx.lineWidth = color ? 0.9 : 2.6;
      ctx.stroke();
    }
  }

  function diamond(ctx, point) {
    // Leave the star visible when an evaluation policy reaches the optimum.
    const [x, y] = project(point), [u, v] = project(optimum);
    const reached = Math.hypot(x - u, y - v) < 8;
    marker(ctx, point, 'diamond', reached ? null : green, reached ? 12 : 6.6);
  }

  function curve(ctx, from, to, color, size) {
    const path = Array.from({ length: 41 }, (_, i) => project(lerp(from, to, i / 40)));
    stroke(ctx, path, color, size);
  }

  function trail(ctx, points, color, kind) {
    const path = [project(points[0])];
    for (let i = 1; i < points.length; i++) {
      // Sample on the surface even for the long first steps of augmented PG.
      for (let j = 1; j <= 10; j++) path.push(project(lerp(points[i-1], points[i], j / 10)));
    }
    stroke(ctx, path, 'white', 3.6);
    stroke(ctx, path, color, 2.4);
    let [x, y] = path[0];
    for (const point of points.slice(0, -1)) {
      const [u, v] = project(point);
      if (Math.hypot(u - x, v - y) < 6) continue;
      marker(ctx, point, kind, color, 2.8);
      x = u;
      y = v;
    }
    marker(ctx, initial, kind, color, 4);
    marker(ctx, initial, kind, 'white', 1);
  }

  const clamp = t => Math.max(0, Math.min(1, t));
  const ease = t => clamp(t) ** 2 * (3 - 2 * clamp(t));

  const metaLabel = lab.querySelector('.irpo-meta');
  const subLabel = lab.querySelector('.irpo-sub');
  const evalLabel = lab.querySelector('.irpo-eval');

  // Keep text at browser resolution when the canvas is scaled down.
  function label(element, point, dx, dy, color, strength, elapsed) {
    const [px, py] = project(point);
    const x = Math.max(50, Math.min(width - 50, px + dx));
    const y = Math.max(18, Math.min(height - 18, py + dy));
    const pulse = ease(elapsed / 0.24) * ease((0.64 - elapsed) / 0.4);
    element.style.left = (100 * x / width) + '%';
    element.style.top = (100 * y / height) + '%';
    element.style.color = color;
    element.style.opacity = 0.68 + 0.32 * strength;
    element.style.setProperty('--pulse', 1 + 0.05 * pulse);
  }

  const play = lab.querySelector('.irpo-play');
  const timeline = lab.querySelector('.irpo-time');
  const counter = lab.querySelector('.irpo-update');
  const settings = lab.querySelectorAll('.irpo-settings input[type=number]');
  const rounds = 3, slow = 4.5, fast = 8;
  const duration = rounds * slow + fast;
  timeline.max = duration;
  timeline.value = duration;
  let run;

  function render(time) {
    const { history, adapt, evaluate, rewards, pgReward, n } = run;
    // Slow down the first few rounds to show adaptation, evaluation and the
    // meta step separately. Then carry the whole rollout with the meta-policy.
    const joint = time >= rounds * slow;
    const t = joint ? (time - rounds * slow) / fast : time / slow;
    const progress = joint ? rounds + (updates - rounds) * (0.15 * t + 0.85 * t ** 2) : t;
    const i = Math.floor(progress), phase = progress - i;
    const row = history[i], next = history[Math.min(i + 1, updates)];
    const motion = joint ? phase : ease((phase - 0.68) / 0.32);
    const steps = joint ? n : n * ease(phase / 0.36);
    const meta = lerp(row.meta, next.meta, motion);
    const together = joint || (i === rounds - 1 && motion > 0);
    const origin = together ? meta : row.meta;
    const current = together ? evaluate(origin) : row.evaluation;
    const evaluated = steps === n ? current : history[i-1]?.evaluation;
    const past = history.slice(0, i + 1);
    const ctx = plots[0];

    for (const panel of plots) panel.drawImage(surface, 0, 0, width, height);
    trail(ctx, [...past.map(h => h.meta), meta], blue, 'circle');
    for (let j = 0; j < rewards.length; j++) {
      const c = rewards[j], color = colors[j];
      ctx.setLineDash([3, 3]);
      curve(ctx, origin, c, color, 1);
      ctx.setLineDash([]);
      const end = adapt(origin, c, steps);
      curve(ctx, origin, end, color, 2);
      for (let s = 1; s < steps; s++) marker(ctx, adapt(origin, c, s), 'square', color, 2.5);
      if (steps > 0) marker(ctx, end, 'square', color, 3.5);
      marker(ctx, c, 'star', color, 7.5);
    }
    for (const h of history.slice(0, i)) marker(ctx, h.evaluation.point, 'diamond', green, 2.7);
    marker(ctx, meta, 'circle', blue, 5.2);
    marker(ctx, optimum, 'star', gold, 8.5);
    if (evaluated) diamond(ctx, evaluated.point);

    const done = ease((phase - 0.32) / 0.05);
    const moving = ease((phase - 0.63) / 0.05);
    const elapsed = offset => together ? time - (rounds - 0.32) * slow : (phase - offset) * slow;

    // Keep a single set of labels when several subpolicies share the same start.
    const multi = rewards.length > 1;
    const [mx, my] = project(meta);
    const leftY = multi ? project(rewards[1])[1] : 0;
    const clearance = ease((54 - Math.abs(my - leftY)) / 32);
    // Keep the wider text clear of the ticks on the left axis.
    const margin = 56 + 14 * ease((leftY - my) / 20);
    const metaX = multi ? Math.max(margin, mx - 56 - 36 * clearance) : mx - 52;
    const lift = multi ? -27 * ease((110 - mx) / 20) + 10 * ease((mx - 180) / 50)
      : -27 * ease((95 - mx) / 20);
    label(metaLabel, meta, metaX - mx, lift, blue, together ? 1 : moving, elapsed(0.68));

    // Follow the branch that supplies the evaluation policy, in its own color.
    const midpoint = lerp(origin, current.point, 0.46 + 0.07 * steps / n);
    let subOffset = 16;
    if (multi) {
      // Keep the text between the lower intrinsic stars on short rollouts.
      const [sx] = project(lerp(origin, current.point, 0.5));
      const left = rewards[3] ? project(rewards[3])[0] + 42 : 0;
      const right = project(rewards[0])[0] - 52;
      const anchor = Math.min(Math.max(left, project(origin)[0] + 58), right);
      subOffset = Math.max(12, anchor - sx);
    }
    label(subLabel, midpoint, subOffset, 24, colors[current.best],
      together ? 1 : 1 - done, elapsed(0));
    evalLabel.hidden = !evaluated;
    if (evaluated) {
      const [ex, ey] = project(evaluated.point);
      let dx, dy;
      if (multi) {
        // Follow the green diamond while leaving space for the gold star.
        dx = Math.min(0, project(optimum)[0] - ex) - 58 + 46 * ease((167 - ex) / 50);
        dy = Math.min(0, leftY - ey) - 25;
      } else {
        const [ox, oy] = project(steps === n ? origin : history[i-1].meta);
        const close = ease((70 - Math.abs(ex - ox)) / 25) * ease((60 - Math.abs(ey - oy)) / 30);
        dx = -48 + 80 * close;
        dy = -15 - 15 * close;
      }
      label(evalLabel, evaluated.point, dx, dy,
        green, together ? 1 : done - moving, elapsed(0.36));
    }

    const point = evaluated?.point || adapt(origin, rewards[current.best], steps);
    scores[0].textContent = landscape(point).value.toFixed(3);
    scores[0].parentElement.style.color = evaluated ? green : steps ? colors[current.best] : blue;
    for (const [index, key] of ['augmented', 'plain'].entries()) {
      const panel = plots[index + 1];
      const p = lerp(row[key], next[key], motion);
      trail(panel, [...past.map(h => h[key]), p], green, 'diamond');
      marker(panel, optimum, 'star', gold, 8.5);
      if (index === 0) marker(panel, rewards[pgReward], 'star', colors[pgReward], 7.5);
      diamond(panel, p);
      scores[index + 1].textContent = landscape(p).value.toFixed(3);
    }
    counter.textContent = 'Update ' + i + ' / ' + updates;
    timeline.setAttribute('aria-valuetext', counter.textContent);
  }

  function legend(selector, className, text) {
    const symbols = run.rewards.map((_, i) => {
      const icon = document.createElement('i');
      icon.className = className;
      icon.style.backgroundColor = colors[i];
      return icon;
    });
    lab.querySelector(selector).replaceChildren(...symbols, text);
  }

  function recalculate() {
    const previous = run?.rewards.length;
    const params = Array.from(settings, field => [field.name, field.nextElementSibling.valueAsNumber]);
    run = simulate(Object.fromEntries(params));
    if (previous !== run.rewards.length) {
      const multi = run.rewards.length > 1;
      legend('.irpo-options', 'irpo-square', multi ? 'Subpolicies' : 'Subpolicy');
      legend('.irpo-targets', 'irpo-star', multi ? 'Intrinsic optima' : 'Intrinsic optimum');
    }
    drawSurface(run.history);
    render(timeline.valueAsNumber);
  }

  let frame, start;
  function pause() {
    cancelAnimationFrame(frame);
    frame = null;
    play.textContent = timeline.valueAsNumber >= duration ? 'Replay' : 'Play';
  }
  function animate(now) {
    const time = Math.min(duration, Math.max(0, (now - start) / 1000));
    timeline.value = time;
    render(time);
    if (time >= duration) pause();
    else frame = requestAnimationFrame(animate);
  }
  play.addEventListener('click', () => {
    if (frame) return pause();
    if (timeline.valueAsNumber >= duration) timeline.value = 0;
    play.textContent = 'Pause';
    start = performance.now() - 1000 * timeline.valueAsNumber;
    frame = requestAnimationFrame(animate);
  });
  timeline.addEventListener('input', () => {
    pause();
    render(timeline.valueAsNumber);
  });
  for (const field of settings) {
    const slider = field.nextElementSibling;
    slider.addEventListener('input', () => {
      field.value = slider.value;
      recalculate();
    });
    field.addEventListener('input', () => {
      if (!field.value || !field.validity.valid) return;
      slider.value = field.value;
      recalculate();
    });
    field.addEventListener('blur', () => { field.value = slider.value; });
  }
  lab.querySelector('.irpo-reset').addEventListener('click', () => {
    for (const field of settings) field.nextElementSibling.value = field.value = field.defaultValue;
    recalculate();
  });
  const expand = lab.querySelector('.irpo-expand');
  if (document.fullscreenEnabled) {
    expand.hidden = false;
    expand.addEventListener('click', () => {
      if (document.fullscreenElement === lab) document.exitFullscreen();
      else lab.requestFullscreen();
    });
    lab.addEventListener('fullscreenchange', () => {
      expand.setAttribute('aria-pressed', String(document.fullscreenElement === lab));
    });
  }

  for (const ctx of plots) {
    const title = ctx.canvas.parentElement.previousElementSibling.textContent;
    ctx.canvas.setAttribute('aria-label', title + ' on the 3D extrinsic return landscape');
  }
  recalculate();
  lab.hidden = false;
})();
