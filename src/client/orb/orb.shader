// DoubbleV's orb, for Metal and for WebGL 2 alike. What differs between the two is in
// the few lines the host puts in front (see OrbRenderer.swift and orb.js), along with
// the colours and times of orb.json.
//
// `p` is the place in the picture: -1 to 1 both ways, y up. All motion comes from whole
// cycles per loop, so every loop closes by itself.

struct Orb {
    float design;    // 1 quicksilver, 2 lids, 3 reeds
    float from, to;  // two states, and how far it is from one to the other
    float blend;
    float time;      // seconds
    float day;       // 1 on a light ground
    float fine;      // one pixel, in units of p
    float small;     // 1 below 32 points
    vec4 early, late; // the level now, and at 7 moments before
};

#define TAU 6.2831853

float loopOf(float s) {
    return s < 0.5 ? LOOP_CONNECTING : s < 1.5 ? LOOP_LISTENING : s < 2.5 ? LOOP_WORKING : LOOP_SPEAKING;
}
float phaseOf(float s, float time) { return fract(time / loopOf(s)); }
float glowOf(float s) {
    return s < 0.5 ? GLOW_CONNECTING : s < 1.5 ? GLOW_LISTENING : s < 2.5 ? GLOW_WORKING : s < 3.5 ? GLOW_SPEAKING : 0.0;
}
float dullOf(float s) { return s > 3.5 ? 1.0 : 0.0; }

/// The level a while ago; 0 is now, 1 the oldest.
float levelAt(Orb o, float ago) {
    float x = clamp(ago, 0.0, 1.0) * 7.0;
    float sum = 0.0, all = 0.0;
    for (int i = 0; i < 8; i++) {
        float d = abs(x - float(i));
        float w = d < 0.5 ? 0.75 - d * d : d < 1.5 ? 0.5 * (1.5 - d) * (1.5 - d) : 0.0;
        sum += w * (i < 4 ? o.early[i] : o.late[i - 4]);
        all += w;
    }
    return sum / all;
}

float softMin(float a, float b, float k) {
    float h = max(k - abs(a - b), 0.0) / k;
    return min(a, b) - h * h * k * 0.25;
}

float capsule(vec2 p, vec2 a, vec2 b, float r) {
    vec2 q = p - a, d = b - a;
    return length(q - d * clamp(dot(q, d) / max(dot(d, d), 1e-5), 0.0, 1.0)) - r;
}

/// A crossed-out microphone, about 1 high: x is the sign, y the gap around its stroke.
vec2 microphone(vec2 p) {
    float head = capsule(p, vec2(0.0, 0.0), vec2(0.0, 0.26), 0.135);
    vec2 q = p - vec2(0.0, 0.03);
    float cup = abs(length(q) - 0.265) - 0.036;
    cup = max(cup, q.y);
    float foot = capsule(p, vec2(0.0, -0.26), vec2(0.0, -0.40), 0.036);
    foot = min(foot, capsule(p, vec2(-0.13, -0.41), vec2(0.13, -0.41), 0.036));
    float sign = min(head, min(cup, foot));
    float gap = capsule(p, vec2(-0.40, 0.42), vec2(0.40, -0.42), 0.088);
    float stroke = capsule(p, vec2(-0.40, 0.42), vec2(0.40, -0.42), 0.042);
    return vec2(min(max(sign, -gap), stroke), stroke);
}

vec4 over(vec4 a, vec4 b) { return a + b * (1.0 - a.a); }

/// The light around it, gone before the edge of the picture.
vec4 glow(Orb o, vec2 p, float away, float strength) {
    float r = length(p);
    float near = exp(-max(away, 0.0) * mix(6.5, 8.0, o.day));
    float a = near * (1.0 - smoothstep(0.70, 0.985, r)) * strength * (1.0 - o.small);
    vec3 blue = mix(BLUE, BLUE_DEEP, o.day), green = mix(GREEN, GREEN_DEEP, o.day);
    vec3 c = mix(green, blue, smoothstep(-0.5, 0.5, p.y));
    return vec4(c, 1.0) * a * mix(0.75, 0.55, o.day);
}

// MARK: - 1 Quicksilver: a drop of liquid metal whose skin carries the voice

float dropOf(float s, vec3 p, Orb o) {
    float t = TAU * phaseOf(s, o.time);
    if (s < 0.5) {
        // Five drops touch the one in the middle and part again. They are never quite one:
        // that is what listening looks like, and what comes next.
        float apart = 0.80 + 0.20 * cos(t);
        float d = length(p) - mix(0.40, 0.15, apart);
        for (int i = 0; i < 5; i++) {
            float a = TAU * (float(i) + phaseOf(s, o.time)) / 5.0 + 0.3;
            vec3 c = vec3(cos(a), sin(a), 0.0) * mix(0.10, 0.52, apart);
            d = softMin(d, length(p - c) - mix(0.20, 0.155, apart), 0.20);
        }
        return d;
    }
    if (s < 1.5) {
        // Round. Rings run from the edge to the middle: it takes in what it hears.
        float R = 0.545 + 0.010 * sin(t);
        float u = length(p.xy) / R;
        float heard = levelAt(o, 1.0 - u);
        float ring = sin(TAU * 1.45 * u * (0.72 + 0.28 * u) + t);
        float height = (0.010 + 0.046 * heard) * ring * smoothstep(0.05, 0.62, u) * (1.0 - 0.7 * smoothstep(0.8, 1.0, u));
        return length(p) - R - height * (1.0 - o.small);
    }
    if (s < 2.5) {
        // It lets go of the middle and runs around as a ring, thick on one side.
        float a = atan2(p.y, p.x) + t;
        // The middle has no side, which matters while it closes into a ball.
        float side = 0.5 + 0.5 * cos(a);
        float thick = 0.105 + 0.075 * side * side * smoothstep(0.05, 0.30, length(p.xy)) + 0.02 * o.small;
        vec2 q = vec2(length(p.xy) - 0.43, p.z);
        return length(q) - thick;
    }
    if (s < 3.5) {
        // It swells, and its skin swings.
        float r = length(p);
        vec3 n = p / max(r, 0.001);
        float u = length(n.xy);
        float loud = levelAt(o, 0.15 + 0.6 * u);
        float a = atan2(p.y, p.x);
        float edge = u * u * u;
        // Few, wide bulges that swap places, so that it stays a bubble and never a star.
        float swing = edge * (0.52 * cos(2.0 * a + 0.9) * sin(2.0 * t) + 0.58 * cos(3.0 * a - 1.1) * cos(3.0 * t)
                            + 0.40 * cos(4.0 * a + 0.4) * sin(4.0 * t + 1.0) + 0.20 * cos(6.0 * a + 2.0) * cos(5.0 * t));
        float skin = sin(4.0 * n.x + 1.3 + t) * sin(4.4 * n.y - 2.0 * t + 0.2) * (1.0 - 0.7 * edge);
        float R = 0.565 + 0.065 * loud - 0.09 * o.small;
        return r - R - (0.012 + 0.118 * loud) * (1.0 * swing + 0.34 * skin);
    }
    if (s < 4.5) {
        // Sunk down, flat and still.
        vec3 e = vec3(0.60, 0.485, 0.17);
        vec3 q = p - vec3(0.0, -0.03, 0.0);
        float k = length(q / e);
        return k * (k - 1.0) / max(length(q / (e * e)), 0.001);
    }
    return length(p) - 0.15;
}

float drop(vec3 p, Orb o) {
    float scale = 1.1;
    p /= scale;
    float a = dropOf(o.from, p, o);
    if (o.blend <= 0.0) { return a * scale; }
    float b = dropOf(o.to, p, o);
    // On the way, both flow into each other instead of crossing over.
    float m = o.blend;
    return (mix(a, b, m) - 0.05 * m * (1.0 - m)) * scale;
}

/// What the metal mirrors: the icon's blue above, its green below, a dark line between
/// them, and two lamps.
vec3 room(vec3 r, float day) {
    float y = r.y + 0.10 * r.x;
    // Steep steps from light to dark are what makes it metal.
    vec3 sky = mix(LIGHT, BLUE_PALE, smoothstep(0.00, 0.12, y));
    sky = mix(sky, BLUE, smoothstep(0.10, 0.34, y));
    sky = mix(sky, NAVY, smoothstep(0.34, 0.72, y));
    sky = mix(sky, BLUE_LIGHT, smoothstep(0.80, 1.0, y));
    vec3 ground = mix(NAVY_DEEP, GREEN_RIM, smoothstep(0.12, 0.36, -y));
    ground = mix(ground, GREEN, smoothstep(0.34, 0.56, -y));
    ground = mix(ground, GREEN_PALE, 0.80 * smoothstep(0.60, 0.80, -y));
    ground = mix(ground, GREEN_DEEP, smoothstep(0.84, 1.0, -y));
    vec3 c = mix(ground, sky, smoothstep(-0.03, 0.03, y));
    // Behind the viewer it is dim, so that the middle has depth.
    c *= mix(1.0, 0.72, smoothstep(0.55, 1.0, r.z));
    float lamp = smoothstep(0.30, 0.16, abs(r.x + 0.42)) * smoothstep(0.34, 0.16, abs(r.y - 0.60)) * smoothstep(-0.1, 0.2, r.z);
    float strip = smoothstep(0.16, 0.05, abs(r.x - 0.78)) * smoothstep(0.75, 0.35, abs(r.y - 0.05)) * smoothstep(-0.5, 0.0, r.z);
    c = mix(c, vec3(1.0), 0.96 * lamp);
    c = mix(c, LIGHT, 0.75 * strip);
    // The far side: dark against a light ground, bright against a dark one.
    float rim = smoothstep(-0.35, -0.95, r.z);
    return mix(c, mix(mix(BLUE_LIGHT, GREEN_LIGHT, smoothstep(0.25, -0.25, r.y)), mix(BLUE_RIM, GREEN_RIM, smoothstep(0.25, -0.25, r.y)) * 0.55, day), rim * mix(0.6, 0.85, day));
}

vec4 quicksilver(Orb o, vec2 p) {
    float z = 0.80, nearest = 10.0, at = 0.0;
    for (int i = 0; i < 40; i++) {
        float d = drop(vec3(p, z), o);
        if (d < nearest) { nearest = d; at = z; }
        if (d < 0.0015 || z < -0.3) { break; }
        z -= max(d * 0.72, 0.004);
    }
    float body = 1.0 - smoothstep(0.0, 1.6 * o.fine, nearest - 0.0015);
    float dull = mix(dullOf(o.from), dullOf(o.to), o.blend);
    float loud = levelAt(o, 0.2);
    float shine = mix(glowOf(o.from), glowOf(o.to), o.blend) * (0.65 + 0.5 * loud);
    vec4 light = glow(o, p, nearest, shine);
    // Something light needs a shadow by day.
    light = over(light, vec4(NAVY_DEEP, 1.0) * 0.16 * o.day * exp(-max(nearest, 0.0) * 22.0) * (1.0 - smoothstep(0.7, 0.95, length(p))) * (1.0 - o.small));
    if (body <= 0.0) { return light; }

    vec3 q = vec3(p, at);
    float e = 0.004;
    float here = drop(q, o);
    vec3 n = normalize(vec3(
        drop(q + vec3(e, 0.0, 0.0), o) - here, drop(q + vec3(0.0, e, 0.0), o) - here,
        drop(q + vec3(0.0, 0.0, e), o) - here));
    vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
    vec3 c = room(r, o.day);

    // Dull: it mirrors nothing, and only has a light side.
    float lit = 0.5 + 0.5 * dot(n, normalize(vec3(-0.35, 0.75, 0.55)));
    vec3 lead = mix(DULL_DEEP * mix(0.75, 0.95, o.day), DULL, lit * lit);
    c = mix(c, lead, dull);
    float isMuted = (abs(o.from - 4.0) < 0.5 ? 1.0 - o.blend : 0.0) + (abs(o.to - 4.0) < 0.5 ? o.blend : 0.0);
    if (isMuted > 0.0) {
        float sign = microphone((p + vec2(0.0, 0.03)) / 0.72).x * 0.72;
        c = mix(c, vec3(1.0), isMuted * (1.0 - smoothstep(-o.fine, o.fine, sign)));
    }
    return over(vec4(c, 1.0) * body, light);
}

// MARK: - 2 Lids: the icon's two lids, and the voice is the light between them

struct Lids {
    float radius, apart, wave, open, turn, curl, dull, mark, seed;
};

Lids lidsOf(float s, Orb o) {
    float t = TAU * phaseOf(s, o.time);
    Lids l;
    l.radius = 0.60; l.apart = 0.0; l.wave = 0.0; l.open = 0.0; l.turn = 0.0; l.curl = 0.0;
    l.dull = 0.0; l.mark = 0.0; l.seed = 1.0;
    if (s < 0.5) {
        // Two halves look for each other.
        float a = 0.5 + 0.5 * cos(t);
        l.radius = 0.50; l.apart = 0.17 * a * a * (3.0 - 2.0 * a); l.open = 0.012;
    } else if (s < 1.5) {
        l.radius = 0.57 + 0.008 * sin(t); l.wave = 1.0; l.open = 0.022;
    } else if (s < 2.5) {
        l.radius = 0.57; l.turn = -t; l.curl = 1.0; l.open = 0.030;
    } else if (s < 3.5) {
        l.radius = 0.64 + 0.03 * levelAt(o, 0.1); l.open = 0.05; l.wave = 2.0;
    } else if (s < 4.5) {
        l.radius = 0.55; l.dull = 1.0; l.mark = 1.0; l.seed = 0.0;
    } else {
        l.radius = 0.15; l.dull = 1.0; l.seed = 0.0;
    }
    return l;
}

/// The middle of the seam (x) and half its height (y) at a place across.
vec2 seamOf(float s, Lids l, float x, Orb o) {
    float t = TAU * phaseOf(s, o.time);
    float bold = 1.0 + 0.6 * o.small;
    float u = clamp(x / l.radius, -1.0, 1.0);
    float ends = 1.0 - u * u;
    float side = sqrt(u * u + 0.03); // from the middle, without a kink there
    float middle = 0.0, half_ = l.open;
    if (l.wave > 0.5 && l.wave < 1.5) {
        float heard = levelAt(o, 1.0 - side);
        middle = bold * (0.022 + 0.13 * heard) * ends * sin(TAU * 1.25 * side + t);
    }
    if (l.wave > 1.5) {
        float loud = levelAt(o, side);
        float beat = 0.55 + 0.45 * sin(TAU * 1.55 * side - 3.0 * t);
        float beat2 = 0.75 + 0.25 * sin(TAU * 2.6 * u + 2.0 * t);
        half_ = l.open + bold * 0.40 * loud * ends * beat * beat2;
        middle = 0.03 * loud * ends * sin(TAU * 0.8 * u + t);
    }
    middle += l.curl * 0.19 * sin(TAU * 0.5 * u) * -1.0 * ends * 1.35;
    return vec2(middle, half_);
}

vec4 lids(Orb o, vec2 p) {
    Lids a = lidsOf(o.from, o), b = lidsOf(o.to, o);
    float m = o.blend;
    Lids l;
    l.radius = mix(a.radius, b.radius, m); l.apart = mix(a.apart, b.apart, m); l.open = mix(a.open, b.open, m);
    l.turn = mix(a.turn, b.turn, m); l.dull = mix(a.dull, b.dull, m); l.mark = mix(a.mark, b.mark, m); l.seed = mix(a.seed, b.seed, m);
    float cs = cos(l.turn), sn = sin(l.turn);
    vec2 q = vec2(cs * p.x + sn * p.y, -sn * p.x + cs * p.y);
    a.radius = l.radius; b.radius = l.radius;
    vec2 seam = mix(seamOf(o.from, a, q.x, o), seamOf(o.to, b, q.x, o), m);
    float e = 0.01;
    vec2 seam2 = mix(seamOf(o.from, a, q.x + e, o), seamOf(o.to, b, q.x + e, o), m);
    float slopeUp = (seam2.x + seam2.y - seam.x - seam.y) / e, slopeDown = (seam2.x - seam2.y - seam.x + seam.y) / e;

    float up = max(length(q - vec2(0.0, l.apart)) - l.radius, (seam.x + seam.y + l.apart - q.y) / sqrt(1.0 + slopeUp * slopeUp));
    float down = max(length(q + vec2(0.0, l.apart)) - l.radius, (q.y - (seam.x - seam.y - l.apart)) / sqrt(1.0 + slopeDown * slopeDown));
    float ball = length(q) - l.radius - l.apart * 0.2;
    float together = 1.0 - smoothstep(0.0, 0.05, l.apart);

    float w = o.fine;
    float isUp = 1.0 - smoothstep(-w, w, up), isDown = 1.0 - smoothstep(-w, w, down);
    float isBall = (1.0 - smoothstep(-w, w, ball)) * together;
    float r = length(q) / l.radius;
    vec3 blue = mix(BLUE_PALE, BLUE, smoothstep(0.0, 0.52, r));
    blue = mix(blue, BLUE_RIM, smoothstep(0.45, 1.0, r));
    vec3 green = mix(GREEN_PALE, GREEN, smoothstep(0.0, 0.52, r));
    green = mix(green, GREEN_RIM, smoothstep(0.45, 1.0, r));
    // Glass: a window above, and light gathered along the lower edge. They stay as it turns.
    vec2 s = p / l.radius;
    float window = smoothstep(0.30, 0.0, length((s - vec2(-0.24, 0.66)) * vec2(0.62, 1.5)));
    float gathered = smoothstep(0.80, 0.97, length(s)) * smoothstep(-0.2, -0.9, s.y);
    vec3 lid = mix(green, blue, isUp / max(isUp + isDown, 0.001));
    lid += 0.42 * window + 0.12 * gathered;
    vec3 lead = mix(DULL_DEEP, DULL, smoothstep(-0.9, 0.9, s.y));
    lid = mix(lid, lead, l.dull);

    // The light between them.
    float inSeam = max(abs(q.y - seam.x) - seam.y, ball);
    float line = exp(-max(inSeam, 0.0) * 26.0) * l.seed;
    vec3 inside = mix(NAVY, mix(BLUE_DEEP, LIGHT, together * together), clamp(l.seed, 0.0, 1.0));
    float loud = levelAt(o, 0.2);
    float shine = mix(glowOf(o.from), glowOf(o.to), m) * (0.65 + 0.5 * loud);

    vec4 c = vec4(mix(lid, vec3(1.0), 0.55 * line * (1.0 - l.dull)), 1.0) * max(isUp, isDown);
    c = over(c, vec4(mix(lead, inside, 1.0 - l.dull), 1.0) * isBall);
    // Apart, a grain of light waits in the middle.
    float grain = length(p) - 0.055;
    c = over(vec4(mix(LIGHT, BLUE_DEEP, o.day), 1.0) * (1.0 - smoothstep(-w, w, grain)) * (1.0 - together) * l.seed, c);
    if (l.mark > 0.0) {
        float sign = microphone(p / 0.74).x * 0.74;
        c = over(vec4(1.0) * l.mark * (1.0 - smoothstep(-w, w, sign)), c);
    }
    return over(c, glow(o, p, min(min(up, down), mix(1.0, ball, together)), shine));
}

// MARK: - 3 Reeds: nine reeds that make a ball, and the voice plays them

float reedOf(float s, float u, float R, Orb o) {
    float t = TAU * phaseOf(s, o.time);
    float round_ = sqrt(max(1.0 - u * u, 0.0)) * R;
    float bold = 1.0 + 0.5 * o.small;
    if (s < 0.5) {
        // From the middle out they stand up, and lie down again.
        float a = 0.5 - 0.5 * cos(t - 1.7 * abs(u));
        a = smoothstep(0.20, 0.85, a);
        return mix(0.0, round_, a);
    }
    if (s < 1.5) {
        float heard = levelAt(o, 1.0 - abs(u));
        return round_ * (0.90 + bold * (0.05 + 0.22 * heard) * sin(TAU * 0.9 * abs(u) + t));
    }
    if (s < 2.5) {
        // One stands up after the other, there and back.
        float at = -cos(t) * 0.95;
        return 0.36 * exp(-(u - at) * (u - at) / 0.10);
    }
    if (s < 3.5) {
        float loud = levelAt(o, abs(u));
        float beat = 0.5 + 0.5 * sin(TAU * 1.35 * abs(u) - 3.0 * t + 0.6 * u);
        float beat2 = sin(TAU * 2.2 * u + 2.0 * t);
        float tall = 0.10 + loud * (0.35 + 0.95 * beat + 0.22 * beat2);
        return min(mix(0.30, 1.0, 1.0 - u * u) * tall * 0.86, 0.80 - 0.05 * o.small);
    }
    return s < 4.5 ? round_ : 0.0;
}

vec4 reeds(Orb o, vec2 p) {
    float m = o.blend;
    float count = o.small > 0.75 ? 5.0 : o.small > 0.25 ? 7.0 : 9.0;
    float R = mix(o.from > 2.5 && o.from < 3.5 ? 0.62 : 0.56, o.to > 2.5 && o.to < 3.5 ? 0.62 : 0.56, m);
    float pitch = 2.0 * R / count, width = pitch * 0.38;
    float d = 10.0;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        if (k > count - 0.5) { break; }
        float x = -R + (k + 0.5) * pitch;
        float h = mix(reedOf(o.from, x / R, R, o), reedOf(o.to, x / R, R, o), m);
        float b = capsule(p, vec2(x, -max(h - width, 0.0)), vec2(x, max(h - width, 0.0)), width);
        d = min(d, b);
    }
    float isMuted = (abs(o.from - 4.0) < 0.5 ? 1.0 - m : 0.0) + (abs(o.to - 4.0) < 0.5 ? m : 0.0);
    float isOver = (abs(o.from - 5.0) < 0.5 ? 1.0 - m : 0.0) + (abs(o.to - 5.0) < 0.5 ? m : 0.0);
    d = mix(d, length(p) - 0.54, isMuted);
    d = mix(d, length(p) - 0.15, isOver);
    float dull = max(isMuted, isOver);
    float body = 1.0 - smoothstep(-o.fine, o.fine, d);
    vec3 c = mix(mix(GREEN_LIGHT, GREEN_DEEP, o.day), mix(BLUE_LIGHT, BLUE_DEEP, o.day), smoothstep(-0.42, 0.42, p.y));
    // The light comes from the middle of the ball.
    float core = exp(-dot(p, p) * 5.0);
    c = mix(c, mix(LIGHT, mix(GREEN, BLUE, smoothstep(-0.1, 0.1, p.y)), o.day), core * mix(0.85, 0.45, o.day));
    c = mix(c, mix(DULL_DEEP, DULL, smoothstep(-0.5, 0.5, p.y)), dull);
    vec4 all = vec4(c, 1.0) * body;
    if (isMuted > 0.0) {
        float sign = microphone(p / 0.74).x * 0.74;
        all = over(vec4(1.0) * isMuted * (1.0 - smoothstep(-o.fine, o.fine, sign)), all);
    }
    float loud = levelAt(o, 0.2);
    float shine = mix(glowOf(o.from), glowOf(o.to), m) * (0.65 + 0.5 * loud);
    return over(all, glow(o, p, max(d, 0.0) * 0.8 + 0.1 * max(length(p) - 0.3, 0.0), shine * 0.9));
}

vec4 orb(Orb o, vec2 p) {
    return o.design < 1.5 ? quicksilver(o, p) : o.design < 2.5 ? lids(o, p) : reeds(o, p);
}
