//! mine: turns a site's artwork into a Mac icon that sits with the system's own: a near-black tile with the glyph
//! lifted off its background for dark, the original look for light, and a gray version for tinted.

use image::{Rgba, RgbaImage};

pub const SIDE: u32 = 1024;
const TILE_TOP: [f32; 3] = [31.0, 31.0, 31.0];
const TILE_BOTTOM: [f32; 3] = [14.0, 14.0, 14.0];
const GRAY_TOP: [f32; 3] = [142.0, 142.0, 142.0];
const GRAY_BOTTOM: [f32; 3] = [108.0, 108.0, 108.0];
const RING: f32 = 0.07;
const FLAT_LIMIT: f32 = 14.0;
const FAINT: f32 = 10.0;
const CLEAR: f32 = 70.0;

type Rgb = [f32; 3];

/// The rim of the artwork, where iOS draws its glass highlight. Nothing there belongs to the glyph.
fn rim(x: u32, y: u32, size: u32) -> bool {
    let half = size as f32 / 2.0;
    let reach = half * (1.0 - 2.0 * RING);
    let radius = half * 0.6;
    let over = |v: u32| ((v as f32 + 0.5 - half).abs() - reach + radius).max(0.0);
    over(x).hypot(over(y)) >= radius
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fill {
    pub top: Rgb,
    pub bottom: Rgb,
}

impl Fill {
    fn at(&self, y: u32, height: u32) -> Rgb {
        let t = y as f32 / height.max(2).saturating_sub(1) as f32;
        std::array::from_fn(|i| self.top[i] + (self.bottom[i] - self.top[i]) * t)
    }
}

pub struct Look {
    pub fill: Fill,
    pub art: RgbaImage,
}

pub struct IconSet {
    pub light: Look,
    pub dark: Look,
    pub tinted: Look,
}

fn rgb(pixel: &Rgba<u8>) -> Rgb {
    [f32::from(pixel[0]), f32::from(pixel[1]), f32::from(pixel[2])]
}

fn far(a: Rgb, b: Rgb) -> f32 {
    (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f32>().sqrt()
}

fn luma(c: Rgb) -> f32 {
    0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

fn chroma(c: Rgb) -> f32 {
    c.iter().copied().fold(0.0, f32::max) - c.iter().copied().fold(255.0, f32::min)
}

fn step(low: f32, high: f32, x: f32) -> f32 {
    let t = ((x - low) / (high - low)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn put(c: Rgb, alpha: f32) -> Rgba<u8> {
    let byte = |v: f32| v.round().clamp(0.0, 255.0) as u8;
    Rgba([byte(c[0]), byte(c[1]), byte(c[2]), byte(alpha * 255.0)])
}

/// The background when it is one color or a top-to-bottom blend, read just inside the edge where no glyph reaches.
fn background(art: &RgbaImage) -> Option<Fill> {
    let (w, h) = art.dimensions();
    let inset = |size: u32| (size as f32 * RING) as u32;
    let (left, right) = (inset(w), w - 1 - inset(w));
    let rows: Vec<u32> = (h / 4..h * 3 / 4).step_by((h / 64).max(1) as usize).collect();
    let mut samples: Vec<(f32, Rgb)> = Vec::new();
    for &y in &rows {
        for x in [left, right] {
            samples.push((y as f32, rgb(art.get_pixel(x, y))));
        }
    }
    for x in (w / 4..w * 3 / 4).step_by((w / 64).max(1) as usize) {
        for y in [inset(h), h - 1 - inset(h)] {
            samples.push((y as f32, rgb(art.get_pixel(x, y))));
        }
    }
    let n = samples.len() as f32;
    let mean_y = samples.iter().map(|(y, _)| y).sum::<f32>() / n;
    let spread = samples.iter().map(|(y, _)| (y - mean_y).powi(2)).sum::<f32>();
    let line: [(f32, f32); 3] = std::array::from_fn(|i| {
        let mean = samples.iter().map(|(_, c)| c[i]).sum::<f32>() / n;
        let slope = samples.iter().map(|(y, c)| (y - mean_y) * (c[i] - mean)).sum::<f32>() / spread;
        (mean - slope * mean_y, slope)
    });
    let at = |y: f32| -> Rgb { std::array::from_fn(|i| (line[i].0 + line[i].1 * y).clamp(0.0, 255.0)) };
    let off = samples.iter().map(|(y, c)| far(*c, at(*y))).sum::<f32>() / n;
    (off < FLAT_LIMIT).then(|| Fill { top: at(0.0), bottom: at((h - 1) as f32) })
}

/// Marks the background that is joined to the edge, so a white triangle inside a red button stays white.
fn outside(art: &RgbaImage, fill: &Fill) -> Vec<bool> {
    let (w, h) = art.dimensions();
    let index = |x: u32, y: u32| (y * w + x) as usize;
    let ground = |x: u32, y: u32| far(rgb(art.get_pixel(x, y)), fill.at(y, h)) < CLEAR;
    let mut seen = vec![false; (w * h) as usize];
    let mut queue: Vec<(u32, u32)> = Vec::new();
    for y in 0..h {
        for x in 0..w {
            if rim(x, y, w) {
                seen[index(x, y)] = true;
                queue.push((x, y));
            }
        }
    }
    while let Some((x, y)) = queue.pop() {
        let next = [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)];
        for (x, y) in next {
            if x < w && y < h && !seen[index(x, y)] && ground(x, y) {
                seen[index(x, y)] = true;
                queue.push((x, y));
            }
        }
    }
    seen
}

#[derive(Clone, Copy, PartialEq)]
enum Holes {
    Open,
    Kept,
}

/// The glyph alone. Edge pixels are unmixed from the background so no halo of it is left.
fn lift(art: &RgbaImage, fill: &Fill, holes: Holes) -> RgbaImage {
    let (w, h) = art.dimensions();
    let outer = outside(art, fill);
    RgbaImage::from_fn(w, h, |x, y| {
        let color = rgb(art.get_pixel(x, y));
        if rim(x, y, w) {
            return put(color, 0.0);
        }
        if holes == Holes::Kept && !outer[(y * w + x) as usize] {
            return put(color, 1.0);
        }
        let ground = fill.at(y, h);
        let alpha = step(FAINT, CLEAR * 1.6, far(color, ground));
        if alpha < 0.02 {
            return put(color, 0.0);
        }
        put(std::array::from_fn(|i| ground[i] + (color[i] - ground[i]) / alpha.max(0.25)), alpha)
    })
}

struct Shares {
    white: f32,
    black: f32,
    plain: f32,
}

fn shares(glyph: &RgbaImage) -> Shares {
    let (mut all, mut white, mut black, mut plain) = (0.0f32, 0.0, 0.0, 0.0);
    for pixel in glyph.pixels().filter(|pixel| pixel[3] > 200) {
        let c = rgb(pixel);
        all += 1.0;
        if chroma(c) < 45.0 {
            plain += 1.0;
            white += f32::from(u8::from(luma(c) > 190.0));
            black += f32::from(u8::from(luma(c) < 80.0));
        }
    }
    let all = all.max(1.0);
    Shares { white: white / all, black: black / all, plain: plain / all }
}

fn recolored(glyph: &RgbaImage, color: impl Fn(u32, Rgb) -> Rgb) -> RgbaImage {
    RgbaImage::from_fn(glyph.width(), glyph.height(), |x, y| {
        let pixel = glyph.get_pixel(x, y);
        put(color(y, rgb(pixel)), f32::from(pixel[3]) / 255.0)
    })
}

/// Enough light to read on the near-black tile.
fn lit(c: Rgb) -> Rgb {
    let level = luma(c);
    if level >= 70.0 {
        return c;
    }
    let lift = (70.0 - level) / (255.0 - level);
    std::array::from_fn(|i| c[i] + (255.0 - c[i]) * lift)
}

fn gray(glyph: &RgbaImage) -> RgbaImage {
    recolored(glyph, |_, c| [115.0 + (luma(c) * 0.3 + 63.5) * step(15.0, 50.0, luma(c)); 3])
}

fn tile() -> Fill {
    Fill { top: TILE_TOP, bottom: TILE_BOTTOM }
}

fn gray_tile() -> Fill {
    Fill { top: GRAY_TOP, bottom: GRAY_BOTTOM }
}

/// A white glyph over a blend of colors (Instagram): the glyph takes the colors around it.
fn lift_from_blend(art: &RgbaImage) -> Option<RgbaImage> {
    let (w, h) = art.dimensions();
    let small = image::imageops::resize(art, 64, 64, image::imageops::FilterType::Triangle);
    let white = |c: Rgb| step(105.0, 185.0, c.iter().copied().fold(255.0, f32::min));
    let mut share = 0.0;
    let glyph = RgbaImage::from_fn(w, h, |x, y| {
        let alpha = if rim(x, y, w) { 0.0 } else { white(rgb(art.get_pixel(x, y))) };
        share += alpha;
        put([255.0; 3], alpha)
    });
    share /= (w * h) as f32;
    if !(0.04..0.4).contains(&share) {
        return None;
    }
    let mut field = vec![[0.0f32; 4]; 64 * 64];
    for (x, y, pixel) in small.enumerate_pixels() {
        let c = rgb(pixel);
        let weight = 1.0 - white(c).max(step(60.0, 20.0, chroma(c)));
        field[(y * 64 + x) as usize] = [c[0] * weight, c[1] * weight, c[2] * weight, weight];
    }
    for _ in 0..40 {
        let was = field.clone();
        for y in 0..64usize {
            for x in 0..64usize {
                let mut sum = [0.0f32; 4];
                for (dx, dy) in [(0i32, 0i32), (1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (nx, ny) = ((x as i32 + dx).clamp(0, 63), (y as i32 + dy).clamp(0, 63));
                    for (total, part) in sum.iter_mut().zip(was[(ny * 64 + nx) as usize]) {
                        *total += part / 5.0;
                    }
                }
                field[y * 64 + x] = sum;
            }
        }
    }
    let colors = RgbaImage::from_fn(64, 64, |x, y| {
        let [r, g, b, weight] = field[(y * 64 + x) as usize];
        let c = [r, g, b].map(|v| v / weight.max(1e-4));
        let peak = c.iter().copied().fold(1.0, f32::max);
        put(lit(c.map(|v| v * (245.0 / peak).max(1.0))), 1.0)
    });
    let colors = image::imageops::resize(&colors, w, h, image::imageops::FilterType::CatmullRom);
    Some(RgbaImage::from_fn(w, h, |x, y| {
        put(rgb(colors.get_pixel(x, y)), f32::from(glyph.get_pixel(x, y)[3]) / 255.0)
    }))
}

fn cut_out(art: &RgbaImage) -> bool {
    let clear = art.pixels().filter(|pixel| pixel[3] < 20).count();
    clear as f32 / (art.width() * art.height()).max(1) as f32 > 0.12
}

/// Scales a cut-out logo so it fills the tile the way a system glyph does.
fn seated(art: &RgbaImage) -> RgbaImage {
    let solid = |pixel: &Rgba<u8>| pixel[3] > 20;
    let (mut x0, mut y0, mut x1, mut y1) = (art.width(), art.height(), 0, 0);
    for (x, y, _) in art.enumerate_pixels().filter(|(_, _, pixel)| solid(pixel)) {
        (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
    }
    let mut out = RgbaImage::new(SIDE, SIDE);
    if x1 <= x0 || y1 <= y0 {
        return out;
    }
    let glyph = image::imageops::crop_imm(art, x0, y0, x1 - x0 + 1, y1 - y0 + 1).to_image();
    let room = SIDE as f32 * 0.66;
    let scale = room / glyph.width().max(glyph.height()) as f32;
    let (w, h) = ((glyph.width() as f32 * scale) as u32, (glyph.height() as f32 * scale) as u32);
    let glyph = image::imageops::resize(&glyph, w.max(1), h.max(1), image::imageops::FilterType::Lanczos3);
    image::imageops::overlay(&mut out, &glyph, i64::from((SIDE - w) / 2), i64::from((SIDE - h) / 2));
    out
}

fn on_dark(glyph: RgbaImage, open: RgbaImage, ground: Option<Fill>) -> RgbaImage {
    let found = shares(&glyph);
    let colored = ground.filter(|fill| chroma(fill.at(1, 2)) > 60.0);
    if let Some(fill) = colored {
        let h = glyph.height();
        let bare = shares(&open);
        if bare.white > 0.7 && bare.black < 0.02 {
            return recolored(&open, |y, _| lit(fill.at(y, h)));
        }
        if found.black > 0.2 {
            return recolored(&glyph, |y, c| {
                if chroma(c) < 45.0 && luma(c) < 110.0 { lit(fill.at(y, h)) } else { c }
            });
        }
        return glyph;
    }
    if found.plain > 0.9 && found.black > 0.25 {
        return recolored(&open, |_, _| [255.0; 3]);
    }
    glyph
}

/// Builds the three looks from square artwork (an app icon) or a cut-out logo.
pub fn make(art: &RgbaImage) -> IconSet {
    if cut_out(art) {
        let glyph = seated(art);
        let dark = on_dark(glyph.clone(), glyph.clone(), None);
        let pale = shares(&glyph).white > 0.6;
        let white = Fill { top: [255.0; 3], bottom: [236.0; 3] };
        return IconSet {
            light: Look { fill: if pale { tile() } else { white }, art: glyph },
            tinted: Look { fill: gray_tile(), art: gray(&dark) },
            dark: Look { fill: tile(), art: dark },
        };
    }
    let art = image::imageops::resize(art, SIDE, SIDE, image::imageops::FilterType::Lanczos3);
    if let Some(fill) = background(&art) {
        let glyph = lift(&art, &fill, Holes::Kept);
        let open = lift(&art, &fill, Holes::Open);
        let dark = on_dark(glyph.clone(), open, Some(fill));
        return IconSet {
            light: Look { fill, art: glyph },
            tinted: Look { fill: gray_tile(), art: gray(&dark) },
            dark: Look { fill: tile(), art: dark },
        };
    }
    let trim = SIDE / 40;
    let inner = image::imageops::crop_imm(&art, trim, trim, SIDE - 2 * trim, SIDE - 2 * trim).to_image();
    let full = image::imageops::resize(&inner, SIDE, SIDE, image::imageops::FilterType::Lanczos3);
    let dark = lift_from_blend(&full);
    IconSet {
        tinted: Look { fill: gray_tile(), art: gray(dark.as_ref().unwrap_or(&full)) },
        dark: Look { fill: tile(), art: dark.unwrap_or_else(|| full.clone()) },
        light: Look { fill: tile(), art: full },
    }
}

/// One look flattened onto its tile with the corners cut, for the preview and the older .icns file.
pub fn flattened(look: &Look, side: u32, margin: f32) -> RgbaImage {
    let art = image::imageops::resize(&look.art, side, side, image::imageops::FilterType::Lanczos3);
    let inset = side as f32 * margin;
    let half = side as f32 / 2.0 - inset;
    let scale = side as f32 / (2.0 * half);
    let art = if margin > 0.0 {
        let inner = (2.0 * half) as u32;
        image::imageops::resize(&look.art, inner, inner, image::imageops::FilterType::Lanczos3)
    } else {
        art
    };
    let radius = half * 0.46;
    RgbaImage::from_fn(side, side, |x, y| {
        let (dx, dy) = (x as f32 + 0.5 - side as f32 / 2.0, y as f32 + 0.5 - side as f32 / 2.0);
        let (qx, qy) = ((dx.abs() - half + radius).max(0.0), (dy.abs() - half + radius).max(0.0));
        let corner = (qx.powf(2.4) + qy.powf(2.4)).powf(1.0 / 2.4) - radius;
        let cover = (0.5 - corner).clamp(0.0, 1.0);
        if cover <= 0.0 {
            return Rgba([0, 0, 0, 0]);
        }
        let (ax, ay) = ((x as f32 - inset).max(0.0) as u32, (y as f32 - inset).max(0.0) as u32);
        let ground = look.fill.at((ay as f32 * scale) as u32, (side as f32 * scale) as u32);
        let pixel = art.get_pixel(ax.min(art.width() - 1), ay.min(art.height() - 1));
        let alpha = f32::from(pixel[3]) / 255.0;
        let over = rgb(pixel);
        put(std::array::from_fn(|i| ground[i] + (over[i] - ground[i]) * alpha), cover)
    })
}
