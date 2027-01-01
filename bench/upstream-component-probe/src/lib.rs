//! Fixed, bounded executable feasibility checks of three real upstream
//! libraries. No application/runtime integration, no filesystem or host
//! calls, no variable-size input. Development evidence only.
use harfrust::{Buffer, Direction, Font, ShapeOptions, ShaperFont, shape};
use taffy::prelude::*;
use tiny_skia::{FillRule, Paint, PathBuilder, Pixmap, Rect, Transform};

/// Check three actual flex children, gap and container geometry.
#[no_mangle]
pub extern "C" fn layout_probe() -> u32 {
    let mut tree: TaffyTree<()> = TaffyTree::new();
    let mut children = Vec::new();
    for _ in 0..3 {
        children.push(tree.new_leaf(Style {
            size: Size { width: length(20.0), height: length(20.0) },
            ..Default::default()
        }).unwrap());
    }
    let root = tree.new_with_children(Style {
        display: Display::Flex,
        gap: Size { width: length(10.0), height: zero() },
        ..Default::default()
    }, &children).unwrap();
    tree.compute_layout(root, Size::MAX_CONTENT).unwrap();
    let container = tree.layout(root).unwrap();
    assert_eq!(container.size, Size { width: 80.0, height: 20.0 });
    let xs: Vec<u32> = children.iter().enumerate().map(|(i, node)| {
        let l = tree.layout(*node).unwrap();
        assert_eq!(l.size, Size { width: 20.0, height: 20.0 });
        assert_eq!(l.location.x, (i as f32) * 30.0);
        assert_eq!(l.location.y, 0.0);
        l.location.x as u32
    }).collect();
    (xs[0] * 10000 + xs[1] * 100 + xs[2]) + container.size.width as u32 * 1_000_000
}

/// Use Stasis's original fixture with cmap A=1 and advance 760 in 1000 UPM.
#[no_mangle]
pub extern "C" fn shape_probe() -> u32 {
    let bytes = include_bytes!("../../../test/fixtures/original-triangle.ttf");
    let font = Font::new(bytes.as_slice(), 0).unwrap();
    let mut buffer = Buffer::new();
    buffer.push_str("AAA");
    buffer.set_direction(Direction::LeftToRight);
    buffer.guess_segment_properties();
    shape(&ShaperFont::new(&font), &mut buffer, ShapeOptions::new()).unwrap();
    let glyphs = buffer.glyph_infos();
    let positions = buffer.glyph_positions();
    assert_eq!(glyphs.len(), 3);
    for (i, (g, p)) in glyphs.iter().zip(positions).enumerate() {
        assert_eq!(g.glyph_id, 1);
        assert_eq!(g.cluster, i as u32);
        assert_eq!(p.x_advance, 760);
        assert_eq!(p.y_advance, 0);
    }
    positions.iter().map(|p| p.x_advance as u32).sum()
}

/// Use genuine rasterizer for rectangle and antialiased cubic path. Return a
/// packed dimension-independent FNV-1a digest, and retain neither pixel
/// allocation nor upstream context beyond the call.
#[no_mangle]
pub extern "C" fn raster_probe() -> u32 {
    let mut pixmap = Pixmap::new(64, 32).unwrap(); // 8192 bytes
    let mut red = Paint::default();
    red.set_color_rgba8(240, 20, 10, 255);
    pixmap.fill_rect(Rect::from_xywh(2., 2., 16., 12.).unwrap(), &red, Transform::identity(), None);
    let mut blue = Paint::default();
    blue.set_color_rgba8(20, 50, 200, 255);
    blue.anti_alias = true;
    let mut path = PathBuilder::new();
    path.move_to(24., 5.);
    path.cubic_to(56., 2., 54., 30., 24., 25.);
    path.close();
    pixmap.fill_path(&path.finish().unwrap(), &blue, FillRule::Winding, Transform::identity(), None);
    let data = pixmap.data();
    let px = |x: usize, y: usize| &data[(y * 64 + x)*4..(y*64+x)*4+4];
    assert_eq!(px(0,0), &[0,0,0,0]);
    assert_eq!(px(8,8), &[240,20,10,255]);
    assert_eq!(px(32,15), &[20,50,200,255]);
    assert!(data.chunks_exact(4).any(|p| p[3] > 0 && p[3] < 255));
    data.iter().fold(2166136261u32, |h, &b| (h ^ b as u32).wrapping_mul(16777619))
}
