// DoubbleV's orb, for Metal and for WebGL 2 alike. What differs between the two is in
// the few lines the host puts in front (OrbTokens.h, or OrbRenderer.swift by itself), along
// with the colours and times of orb.json.
//
// A drop of liquid metal whose skin carries the voice.
//
// The host also says what a `Picture` is, and has `vec3 pictureAt(Picture, vec2)` to look it up,
// from 0 to 1 both ways and y down. And what a `Life` is, with `float lifeAt(Life, int)`: the
// numbers for what the voice and the fingers do to the skin, see `skinAt`.
//
// `p` is the place in the picture: -1 to 1 both ways, y up. All motion comes from whole
// cycles per loop, so every loop closes by itself.

struct Orb {
    float from, to;  // two states, and how far it is from one to the other
    float blend;
    float time;      // seconds
    float day;       // 1 on a light ground
    float fine;      // one pixel, in units of p
    float small;     // 1 below 32 points
    vec4 early, late; // the level now, and at 7 moments before
    // What the talk is about, which the metal mirrors: two colours, for what's above and
    // below. The fourth of `above` is 1 if there is such a thing, the fourth of `below` if
    // it has a picture. All 0, and the metal mirrors the icon's light as ever.
    vec4 above, below;
    vec4 aboveBefore, belowBefore; // and what it was about before
    float melt;      // how far it is from that one to this one
    // From the app's icon to the drop and back: 0 is the icon's sign, 1 the drop as it is then.
    float way;
    float opens;     // 0 if the icon's two circles meet, 1 if its eye opens
    // Whether it's alive: it shows the voice it hears, gives way under a finger and can be spun.
    // At 0 it's a picture, and nothing of that costs anything or changes a pixel.
    float alive;
    vec4 spin;       // how far it's turned, as a quaternion: 0, 0, 0, 1 if it isn't
    // Only for in here: how high the skin is at a place, and how that changes to the side.
    float skin;
    vec2 slope;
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

/// A colour of what it's about, on the way from what it was about before. Without either
/// it's the icon's.
vec3 lightOf(vec4 before, float hadOne, vec4 now, float hasOne, float melt, vec3 icon) {
    return mix(hadOne > 0.5 ? before.rgb : icon, hasOne > 0.5 ? now.rgb : icon, melt);
}

/// The light around it, gone before the edge of the picture.
vec4 glow(Orb o, vec2 p, float away, float strength) {
    float r = length(p);
    float near = exp(-max(away, 0.0) * mix(6.5, 8.0, o.day));
    float a = near * (1.0 - smoothstep(0.70, 0.985, r)) * strength * (1.0 - o.small);
    vec3 blue = lightOf(o.aboveBefore, o.aboveBefore.w, o.above, o.above.w, o.melt, mix(BLUE, BLUE_DEEP, o.day));
    vec3 green = lightOf(o.belowBefore, o.aboveBefore.w, o.below, o.above.w, o.melt, mix(GREEN, GREEN_DEEP, o.day));
    vec3 c = mix(green, blue, smoothstep(-0.5, 0.5, p.y));
    return vec4(c, 1.0) * a * mix(0.75, 0.55, o.day);
}

// MARK: What the voice and the fingers do. Heights over the skin, in the same units as `p`

/// How large the ball is that they lie on.
#define BALL 0.60

/// What somebody said a while ago; 0 is now, 1 the oldest.
float voiceAt(Life life, float ago) {
    float x = clamp(ago, 0.0, 1.0) * float(VOICE_STEPS - 1);
    int k = int(floor(x + 0.5));
    float d = x - float(k), a = 0.5 - d, b = 0.5 + d;
    return 0.5 * a * a * lifeAt(life, max(k - 1, 0)) + (0.75 - d * d) * lifeAt(life, k)
        + 0.5 * b * b * lifeAt(life, min(k + 1, VOICE_STEPS - 1));
}

/// It starts at the edge, 1, and travels to the middle, 0, where it dies away.
float heardAt(Life life, float u) {
    return voiceAt(life, 1.0 - u) * smoothstep(0.03, 0.34, u) * (0.45 + 0.55 * u) * (1.0 - 0.6 * smoothstep(0.84, 1.0, u));
}

/// Dents under fingers, and waves that run from there around the ball and come back, softer.
/// `n` is a direction from its middle. However many there are, it holds together.
float touchedAt(Life life, vec3 n) {
    float h = 0.0;
    for (int i = 0; i < TOUCHES; i++) {
        int k = VOICE_STEPS + i * 6;
        float dent = lifeAt(life, k + 3), front = lifeAt(life, k + 4), swell = lifeAt(life, k + 5);
        if (dent == 0.0 && swell == 0.0) { continue; }
        float d = length(n - vec3(lifeAt(life, k), lifeAt(life, k + 1), lifeAt(life, k + 2)));
        float ring = (d - 0.80) / 0.26;
        h += dent * (0.30 * exp(-ring * ring) - exp(-d * d / 0.20));
        float way = 2.0 * asin(min(0.5 * d, 1.0));
        float near = (way - front) / 0.34, far = (TAU - way - front) / 0.34;
        h += swell * (1.0 - exp(-d * d * 24.0)) * (exp(-near * near) * cos(4.4 * near) + 0.7 * exp(-far * far) * cos(4.4 * far));
    }
    return h / sqrt(1.0 + h * h / 0.036);
}

float isHearing(Orb o) {
    return (abs(o.from - 1.0) < 0.5 ? 1.0 - o.blend : 0.0) + (abs(o.to - 1.0) < 0.5 ? o.blend : 0.0);
}

float givesWay(float s) { return s < 0.5 ? 0.50 : s < 3.5 ? 1.0 : 0.55; }

/// Both together, as seen from the front.
float skinAt(Orb o, Life life, vec2 p) {
    vec2 s = p / BALL;
    float u = min(length(s), 1.0);
    float h = touchedAt(life, normalize(vec3(s, sqrt(1.05 - u * u))));
    // What's flat or small has less to give.
    h *= mix(givesWay(o.from), givesWay(o.to), o.blend);
    float hears = isHearing(o);
    if (hears > 0.0) { h += heardAt(life, u) * hears; }
    return h * (1.0 - o.small);
}

/// The skin around a place. It hardly bends from one pixel to the next.
Orb feeling(Orb o, Life life, vec2 p) {
    float e = 0.004, here = skinAt(o, life, p);
    o.slope = vec2(skinAt(o, life, p + vec2(e, 0.0)) - here, skinAt(o, life, p + vec2(0.0, e)) - here) / e;
    o.skin = here - dot(o.slope, p);
    return o;
}

vec3 turned(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
/// From how it stands on the screen to how it stands by itself.
vec3 unturned(Orb o, vec3 v) { return turned(vec4(-o.spin.xyz, o.spin.w), v); }

// MARK: The app's icon: two round drops, and light in the lens where they overlap

struct Mark {
    float apart;   // from the middle, in radii: 0.45 in the icon, 0 when they're one
    float radius;
    float angle;   // 0 is upright, as in the icon
    vec3 along;    // from the middle to the upper one
    float light;   // its radius, in theirs
    float drift;   // how far the light is on its way to be a lamp in the metal
    float ball;    // how far the lens is metal rather than a hole
    float single;  // how far that metal is the single drop's, before it's the next state's
};

/// From the icon at 0 to a single round drop at 1.
Mark markAt(float x, float angle) {
    Mark m;
    m.apart = 0.45 * (1.0 - smoothstep(0.08, 0.80, x));
    m.radius = mix(0.52, 0.60, smoothstep(0.10, 1.0, x));
    m.angle = angle;
    m.along = vec3(-sin(angle), cos(angle), 0.0);
    m.light = 0.336 * (1.0 - smoothstep(0.12, 0.72, x));
    m.drift = smoothstep(0.12, 0.72, x);
    m.ball = smoothstep(0.12, 0.58, x);
    m.single = m.ball * (1.0 - smoothstep(0.60, 1.0, x));
    return m;
}

/// Half a turn a loop, as both halves are alike. It lingers upright, where it's the icon.
float turnOf(float time) {
    float v = phaseOf(2.0, time);
    return -0.5 * TAU * (v - 0.75 * sin(TAU * v) / TAU);
}

vec2 axisOf(Mark m) { return m.along.xy * m.apart * m.radius; }

float markField(vec3 p, Mark m) {
    vec3 a = vec3(axisOf(m), m.along.z * m.apart * m.radius);
    return min(length(p - a), length(p + a)) - m.radius;
}

/// How far two circles have become one while they meet, and how far that one is the drop.
float meeting(Orb o) { return o.opens > 0.5 ? 1.0 : clamp((o.way - 0.12) / 0.88, 0.0, 1.0); }
float becoming(Orb o) {
    return o.way >= 1.0 ? 1.0 : o.opens > 0.5 ? smoothstep(0.30, 1.0, o.way) : smoothstep(0.55, 1.0, o.way);
}

bool isAtWork(float s) { return s > 1.5 && s < 2.5; }

/// Working is the icon, turning. On the way to another state it closes to a single drop.
Mark workOf(Orb o) {
    float x = !isAtWork(o.from) ? 1.0 - o.blend : !isAtWork(o.to) ? o.blend : 0.0;
    return markAt(max(x, 1.0 - becoming(o)), turnOf(o.time));
}
/// And as it's spun.
Mark workOf(Orb o, bool isAlive) {
    Mark m = workOf(o);
    if (isAlive) { m.along = turned(o.spin, m.along); }
    return m;
}

/// How much of a place is in the lens.
float lensAt(vec2 p, Mark m, float w) {
    vec2 a = axisOf(m);
    return (1.0 - smoothstep(-w, w, length(p - a) - m.radius)) * (1.0 - smoothstep(-w, w, length(p + a) - m.radius));
}

/// Where the lens closes, the metal in it is that of the single drop to come.
vec3 closing(vec3 n, vec2 p, Mark m, float w) {
    vec2 q = p / m.radius;
    vec3 ball = vec3(q, sqrt(max(1.0 - dot(q, q), 0.0004)));
    return normalize(mix(n, normalize(ball), lensAt(p, m, w) * m.single));
}

/// The lens over the metal: dark, with the light in it, and a bright line along its edges.
vec3 lensOver(vec3 c, Orb o, vec2 p, Mark m) {
    float w = o.fine, isIn = lensAt(p, m, w);
    vec3 white = vec3(1.0);
    float had = o.aboveBefore.w, has = o.above.w;
    vec3 dark = lightOf(o.aboveBefore * 0.25, had, o.above * 0.25, has, o.melt, mix(NAVY_DEEP, BLUE_DEEP * 0.55, 0.45));
    vec3 pale = lightOf(
        mix(o.belowBefore, vec4(1.0), 0.45), had, mix(o.below, vec4(1.0), 0.45), has, o.melt, GREEN_PALE);
    float away = length(p / m.radius - m.drift * vec2(-0.20, 0.32)) - m.light;
    float isLit = smoothstep(0.0, 0.10, m.light);
    float open = 1.0 - m.ball;
    c = mix(c, dark, isIn * open);
    c = mix(c, pale, isIn * exp(-max(away, 0.0) * 4.2) * isLit * mix(0.2, 1.0, open));
    c = mix(c, white, isIn * (1.0 - smoothstep(-w, 2.5 * w, away * m.radius)) * isLit);
    vec2 a = axisOf(m);
    float line = min(abs(length(p - a) - m.radius), abs(length(p + a) - m.radius));
    return mix(c, white, 0.38 * open * mix(0.6, 1.0, isIn) * (1.0 - smoothstep(0.0, 2.2 * w + 0.012, line)));
}

/// The circles as the icon has them, lightest where they meet.
vec3 painted(vec2 p, Mark m) {
    float far = clamp((length(p) / m.radius - 0.35) / 1.1, 0.0, 1.0);
    vec3 above = mix(mix(BLUE_LIGHT, BLUE, smoothstep(0.0, 0.35, far)), BLUE_RIM, smoothstep(0.3, 1.0, far));
    vec3 below = mix(mix(GREEN_LIGHT, GREEN, smoothstep(0.0, 0.35, far)), GREEN_RIM, smoothstep(0.3, 1.0, far));
    return mix(below, above, smoothstep(-0.01, 0.01, dot(p, axisOf(m))));
}

/// All states but working, which is `workOf`.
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
        // Round, with hardly a breath. What it hears runs over its skin; see `heardAt`.
        if (o.alive > 0.5) { return length(p) - 0.545 - 0.004 * sin(t); }
        // In a picture, rings run from the edge to the middle: it takes in what it hears.
        float R = 0.545 + 0.010 * sin(t);
        float u = length(p.xy) / R;
        float heard = levelAt(o, 1.0 - u);
        float ring = sin(TAU * 1.45 * u * (0.72 + 0.28 * u) + t);
        float height = (0.010 + 0.046 * heard) * ring * smoothstep(0.05, 0.62, u) * (1.0 - 0.7 * smoothstep(0.8, 1.0, u));
        return length(p) - R - height * (1.0 - o.small);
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

/// The same where it's working, or comes from there or goes there. By itself, so that the others
/// stay as they are to the pixel.
float dropAtWork(vec3 p, Orb o, bool isAlive) {
    float scale = 1.1;
    p /= scale;
    float work = markField(p * scale, workOf(o, isAlive)) / scale;
    // The icon has its turn already.
    if (isAlive) { p = unturned(o, p); }
    float a = isAtWork(o.from) ? work : dropOf(o.from, p, o);
    if (o.blend <= 0.0) { return a * scale; }
    float b = isAtWork(o.to) ? work : dropOf(o.to, p, o);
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

/// The same with what the talk is about: its colours in place of the icon's, and its picture
/// hung up around the drop. Dark and light lie where they do in `room`, or it were glass.
vec3 subject(vec3 r, vec2 m, Orb o, vec4 above, vec4 below, float place, Picture about) {
    vec3 a = above.rgb, b = below.rgb, white = vec3(1.0);
    float y = r.y + 0.10 * r.x;
    vec3 sky = mix(mix(a, white, 0.85), mix(a, white, 0.50), smoothstep(0.00, 0.12, y));
    sky = mix(sky, a, smoothstep(0.10, 0.34, y));
    sky = mix(sky, a * 0.26, smoothstep(0.34, 0.72, y));
    sky = mix(sky, mix(a, white, 0.25), smoothstep(0.80, 1.0, y));
    vec3 ground = mix(b * 0.14, b * 0.50, smoothstep(0.12, 0.36, -y));
    ground = mix(ground, b, smoothstep(0.34, 0.56, -y));
    ground = mix(ground, mix(b, white, 0.50), 0.80 * smoothstep(0.60, 0.80, -y));
    ground = mix(ground, b * 0.70, smoothstep(0.84, 1.0, -y));
    float isUp = smoothstep(-0.03, 0.03, y);
    vec3 c = mix(ground, sky, isUp);
    if (below.w > 0.0) {
        float high = mix(1.0, 0.94, smoothstep(0.10, 0.40, y));
        high = mix(high, 0.56, smoothstep(0.40, 0.76, y));
        high = mix(high, 1.0, smoothstep(0.80, 1.0, y));
        float low = mix(0.12, 0.72, smoothstep(0.08, 0.30, -y));
        low = mix(low, 1.0, smoothstep(0.34, 0.66, -y));
        low = mix(low, 0.70, smoothstep(0.84, 1.0, -y));
        // As in a mirror, left and right are the other way round.
        vec2 at = vec2(0.5 - 0.44 * m.x, 0.5 - 0.44 * m.y);
        vec3 seen = pictureAt(about, vec2((clamp(at.x, 0.02, 0.98) + place) * 0.5, clamp(at.y, 0.02, 0.98)));
        c = mix(c, seen * mix(low, high, isUp), below.w * mix(0.86, 0.60, o.small));
    }
    c *= mix(1.0, 0.72, smoothstep(0.55, 1.0, r.z));
    float lamp = smoothstep(0.30, 0.16, abs(r.x + 0.42)) * smoothstep(0.34, 0.16, abs(r.y - 0.60)) * smoothstep(-0.1, 0.2, r.z);
    float strip = smoothstep(0.16, 0.05, abs(r.x - 0.78)) * smoothstep(0.75, 0.35, abs(r.y - 0.05)) * smoothstep(-0.5, 0.0, r.z);
    c = mix(c, white, 0.96 * lamp);
    c = mix(c, white, 0.70 * strip);
    float rim = smoothstep(-0.35, -0.95, r.z);
    vec3 far = mix(a, b, smoothstep(0.25, -0.25, r.y));
    return mix(c, far * mix(1.0, 0.36, o.day), rim * mix(0.6, 0.85, o.day));
}

/// All that the metal mirrors. What it's about now pours over what it was about before.
vec3 mirrored(vec3 r, Orb o, Picture about) {
    bool isSettled = o.melt >= 1.0;
    if (o.above.w < 0.5 && (isSettled || o.aboveBefore.w < 0.5)) { return room(r, o.day); }
    // Where it is on a ball: 0 in the middle, 1 at the edge. Even everywhere but there.
    vec2 m = r.xy / sqrt(max(2.0 + 2.0 * r.z, 0.02));
    float poured = isSettled ? 1.0
        : smoothstep(-0.24, 0.24, o.melt * 2.9 - 1.45 + m.y + 0.12 * sin(4.0 * m.x + 5.0 * o.melt));
    vec3 now = vec3(0.0), before = vec3(0.0);
    if (poured > 0.0) { now = o.above.w > 0.5 ? subject(r, m, o, o.above, o.below, 1.0, about) : room(r, o.day); }
    if (poured < 1.0) {
        before = o.aboveBefore.w > 0.5 ? subject(r, m, o, o.aboveBefore, o.belowBefore, 0.0, about) : room(r, o.day);
    }
    return mix(before, now, poured);
}

/// The same in the icon's own colours, whatever it's about.
Orb iconLit(Orb o) {
    o.above = vec4(0.0); o.below = vec4(0.0); o.aboveBefore = vec4(0.0); o.belowBefore = vec4(0.0);
    return o;
}

/// The drop as the voice and the fingers leave it.
float living(vec3 p, Orb o, bool works, bool isAlive) {
    if (!isAlive) { return works ? dropAtWork(p, o, false) : drop(p, o); }
    return (works ? dropAtWork(p, o, true) : drop(unturned(o, p), o)) - o.skin - dot(o.slope, p.xy);
}

/// The same on the way from the icon, out of its two circles or out of its light.
float arriving(vec3 p, Orb o, bool isOnWay, bool works, bool isAlive) {
    if (!isOnWay) { return living(p, o, works, isAlive); }
    float a = markField(p, markAt(meeting(o), 0.0)), m = becoming(o);
    if (m <= 0.0) { return a; }
    return mix(a, living(p, o, works, isAlive), m) - 0.05 * m * (1.0 - m);
}

/// What the metal mirrors once it's turned. All of that turns along, as if it were painted on:
/// light and picture have a side each, with no seam between them.
vec3 mirroredTurned(vec3 n, vec3 r, Orb o, Picture about) {
    float far = smoothstep(0.0, 0.12, 1.0 - o.spin.w * o.spin.w);
    vec3 m = unturned(o, n);
    m = normalize(vec3(m.xy, mix(m.z, sqrt(m.z * m.z + 0.03) + 0.60, far)));
    vec3 c = mirrored(reflect(vec3(0.0, 0.0, -1.0), m), o, about);
    // Its edge stays where it is.
    vec3 blue = lightOf(o.aboveBefore, o.aboveBefore.w, o.above, o.above.w, o.melt, BLUE_LIGHT);
    vec3 green = lightOf(o.belowBefore, o.aboveBefore.w, o.below, o.above.w, o.melt, GREEN_LIGHT);
    vec3 edge = mix(blue, green, smoothstep(0.25, -0.25, r.y)) * mix(1.0, 0.36, o.day);
    return mix(c, edge, far * smoothstep(-0.35, -0.95, r.z) * mix(0.6, 0.85, o.day));
}

/// The drop as it is, or on its way. `around` is how much of its glow and shadow there is.
vec4 dropSeen(Orb o, vec2 p, bool isOnWay, bool works, bool isAlive, float around, float veil, Picture about, Life life) {
    if (isAlive) { o = feeling(o, life, p); }
    // Turned, it's as deep as it's wide.
    float z = isAlive ? 0.98 : 0.80, deepest = isAlive ? -0.80 : -0.3, nearest = 10.0, at = 0.0;
    for (int i = 0; i < 64; i++) {
        if (!isAlive && i >= 40) { break; }
        float d = arriving(vec3(p, z), o, isOnWay, works, isAlive);
        if (d < nearest) { nearest = d; at = z; }
        if (d < 0.0015 || z < deepest) { break; }
        z -= max(d * 0.72, 0.004);
    }
    float body = 1.0 - smoothstep(0.0, 1.6 * o.fine, nearest - 0.0015);
    float dull = mix(dullOf(o.from), dullOf(o.to), o.blend);
    if (isOnWay) { dull *= becoming(o); }
    float loud = levelAt(o, 0.2);
    float shine = mix(glowOf(o.from), glowOf(o.to), o.blend) * (0.65 + 0.5 * loud);
    float metal = o.opens > 0.5 ? 1.0 : smoothstep(0.0, 0.34, o.way);
    if (isOnWay) { shine = mix(GLOW_WORKING, shine, becoming(o)); }
    vec4 light = glow(o, p, nearest, shine);
    if (isOnWay && metal < 1.0) { light = mix(glow(iconLit(o), p, nearest, shine), light, metal); }
    // Something light needs a shadow by day.
    light = over(light, vec4(NAVY_DEEP, 1.0) * 0.16 * o.day * exp(-max(nearest, 0.0) * 22.0) * (1.0 - smoothstep(0.7, 0.95, length(p))) * (1.0 - o.small));
    if (isOnWay) { light *= around; }
    if (body <= 0.0) { return light; }

    vec3 q = vec3(p, at);
    float e = 0.004;
    float here = arriving(q, o, isOnWay, works, isAlive);
    vec3 n = normalize(vec3(
        arriving(q + vec3(e, 0.0, 0.0), o, isOnWay, works, isAlive) - here,
        arriving(q + vec3(0.0, e, 0.0), o, isOnWay, works, isAlive) - here,
        arriving(q + vec3(0.0, 0.0, e), o, isOnWay, works, isAlive) - here));
    if (works) { n = closing(n, p, workOf(o, isAlive), o.fine); }
    if (isOnWay) { n = normalize(mix(closing(n, p, markAt(meeting(o), 0.0), o.fine), n, becoming(o))); }
    vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
    vec3 c = isAlive ? mirroredTurned(n, r, o, about) : mirrored(r, o, about);

    // Dull: it mirrors nothing, and only has a light side.
    float lit = 0.5 + 0.5 * dot(n, normalize(vec3(-0.35, 0.75, 0.55)));
    vec3 lead = mix(DULL_DEEP * mix(0.75, 0.95, o.day), DULL, lit * lit);
    c = mix(c, lead, dull);
    if (works) { c = lensOver(c, o, p, workOf(o, isAlive)); }
    if (isOnWay && o.opens < 0.5) {
        Mark m = markAt(meeting(o), 0.0);
        c = mix(lensOver(painted(p, m), iconLit(o), p, m), lensOver(c, o, p, m), metal);
    }
    float isMuted = (abs(o.from - 4.0) < 0.5 ? 1.0 - o.blend : 0.0) + (abs(o.to - 4.0) < 0.5 ? o.blend : 0.0);
    if (isOnWay) { isMuted *= becoming(o); }
    if (isMuted > 0.0) {
        if (isAlive) {
            // On both of its sides, and not around the edge.
            p = unturned(o, q).xy;
            isMuted *= smoothstep(0.15, 0.40, abs(unturned(o, n).z));
        }
        float sign = microphone((p + vec2(0.0, 0.03)) / 0.72).x * 0.72;
        c = mix(c, vec3(1.0), isMuted * (1.0 - smoothstep(-o.fine, o.fine, sign)));
    }
    if (isOnWay) { c = mix(c, vec3(1.0), veil); }
    return over(vec4(c, 1.0) * body, light);
}

/// The icon's circles part behind its light, as lids do.
vec4 lids(Orb o, vec2 p, float light, Picture about) {
    float shown = 1.0 - smoothstep(0.40, 0.75, o.way);
    if (shown <= 0.0) { return vec4(0.0); }
    Mark m = markAt(0.0, 0.0);
    m.apart = mix(0.45, mix(0.80, 0.52, o.small), smoothstep(0.0, 0.70, o.way));
    m.radius = mix(0.52, 0.47, o.way);
    m.light = light / m.radius;
    float w = o.fine;
    vec2 a = axisOf(m), q = dot(p, a) > 0.0 ? p - a : p + a;
    float d = length(q) - m.radius;
    q /= m.radius;
    vec3 n = normalize(vec3(q, sqrt(max(1.0 - dot(q, q), 0.0004))));
    vec3 c = mix(painted(p, m), mirrored(reflect(vec3(0.0, 0.0, -1.0), n), o, about), 0.6 * smoothstep(0.0, 0.5, o.way));
    Orb icon = iconLit(o);
    c = lensOver(c, icon, p, m);
    return over(vec4(c, 1.0) * (1.0 - smoothstep(0.0, 1.6 * w, d)), glow(icon, p, d, GLOW_WORKING)) * shown;
}

/// `about` has two pictures side by side: what it was about before, and what it is now. Any
/// will do if there's none. So will any `life` if it isn't alive.
vec4 orb(Orb o, vec2 p, Picture about, Life life) {
    bool isAlive = o.alive > 0.5;
    bool works = isAtWork(o.from) || isAtWork(o.to);
    // Each by itself, so that what's left out costs nothing and changes no pixel.
    if (o.way >= 1.0) {
        if (isAlive) { return dropSeen(o, p, false, works, true, 1.0, 0.0, about, life); }
        return works ? dropSeen(o, p, false, true, false, 1.0, 0.0, about, life)
            : dropSeen(o, p, false, false, false, 1.0, 0.0, about, life);
    }
    if (o.opens < 0.5) { return dropSeen(o, p, true, works, isAlive, 1.0, 0.0, about, life); }
    // The light swells until it's the drop.
    float size = mix(0.336 * 0.52 / 0.60, 1.0, smoothstep(0.0, 0.62, o.way));
    Orb inner = o;
    inner.fine = o.fine / size;
    vec4 swelling = dropSeen(
        inner, p / size, true, works, isAlive, smoothstep(0.05, 0.60, o.way), 1.0 - smoothstep(0.12, 0.55, o.way),
        about, life);
    return over(swelling, lids(o, p, 0.60 * size, about));
}
