#![cfg(feature = "host-parse")]
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{parse_html_transfer, load_transfer_js, parse_html_transfer_with};
use serde_json::json;
#[test]
fn live_geometry_and_structured_tree() {
    let mut e = create_engine(vec![],system_clock()).unwrap();
    e.eval(&load_transfer_js(&parse_html_transfer("<!doctype html><style>body{margin:0} .wide{width:240px} #a{height:50px} #b{height:20px}</style><div id=a style='width:100px'></div><div id=b></div>",true))).unwrap();
    assert_eq!(e.eval("globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');[a.offsetWidth,b.offsetTop]").unwrap(),json!([100,50]));
    assert_eq!(e.eval("a.removeAttribute('style');a.className='wide';[a.getBoundingClientRect().width,a.clientWidth,getComputedStyle(a).width]").unwrap(),json!([240,240,"240px"]));
    assert_eq!(e.eval("document.body.insertBefore(b,a);[a.offsetTop,b.offsetTop,a===document.getElementById('a')]").unwrap(),json!([20,0,true]));
    // Parser would foster-parent this child out of the table, breaking shape identity.
    assert_eq!(e.eval("globalThis.table=document.createElement('table');globalThis.illegal=document.createElement('div');illegal.style.width='19px';table.appendChild(illegal);document.body.appendChild(table);__stasisRelayout().mismatches").unwrap(),json!(0));
    assert_eq!(e.eval("a.style.display='none';[a.offsetWidth,a.offsetHeight]").unwrap(),json!([0,0]));
    assert_eq!(e.eval("a.remove();a.getBoundingClientRect().height").unwrap(),json!(0));
}
#[test]
fn actual_geometry_observers_and_cold_restore() {
    let mut e = create_engine(vec![],system_clock()).unwrap();
    e.eval(&load_transfer_js(&parse_html_transfer("<!doctype html><style>body{margin:0} #a{width:100px;height:50px} #b{height:100px}</style><div id=a></div><div id=b></div>",true))).unwrap();
    e.eval("globalThis.a=document.getElementById('a');globalThis.r=[];globalThis.i=[];globalThis.ro=new ResizeObserver(es=>r.push(es[0].contentRect.width));globalThis.io=new IntersectionObserver(es=>i.push(es[0].isIntersecting),{threshold:[0,.5,1]});ro.observe(a);io.observe(a)").unwrap();
    assert_eq!(e.eval("[r,i]").unwrap(),json!([[100],[true]]));
    e.eval("a.style.width='240px';a.style.position='absolute';a.style.top='900px'").unwrap();
    assert_eq!(e.eval("[r,i]").unwrap(),json!([[100,240],[true,false]]));
    let snap=e.snapshot();
    let mut restored=restore_engine(&[&snap],None,vec![],system_clock()).unwrap();
    restored.eval("a.style.width='120px';a.style.top='0px'").unwrap();
    assert_eq!(restored.eval("[r,i,a===document.getElementById('a')]").unwrap(),json!([[100,240,120],[true,false,true],true]));
    restored.eval("ro.disconnect();io.disconnect();a.style.width='48px'").unwrap();
    assert_eq!(restored.eval("[r,i,a.offsetWidth]").unwrap(),json!([[100,240,120],[true,false,true],48]));
}
#[test]
fn cached_stylesheets_and_character_data() {
    let mut resolver=|href:&str| (href=="x.css").then(||"#a{width:100px} #a.wide{width:240px}".to_string());
    let tree=parse_html_transfer_with("<!doctype html><link rel=stylesheet href=x.css><style id=s>#a{height:10px}</style><div id=a></div>",true,Some(&mut resolver));
    let mut e=create_engine(vec![],system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("globalThis.a=document.getElementById('a');a.className='wide';document.getElementById('s').firstChild.data='#a{height:70px}';[a.offsetWidth,a.offsetHeight]").unwrap(),json!([240,70]));
}

#[test]
fn viewport_scroll_and_intersection_threshold() {
    let mut e=create_engine(vec![],system_clock()).unwrap();
    e.eval(&load_transfer_js(&parse_html_transfer("<!doctype html><style>body{margin:0} #spacer{height:900px} #a{width:50vw;height:100px}</style><div id=spacer></div><div id=a></div>",true))).unwrap();
    e.eval("globalThis.a=document.getElementById('a');globalThis.hits=[];globalThis.io=new IntersectionObserver(es=>hits.push(es[0].isIntersecting));io.observe(a)").unwrap();
    assert_eq!(e.eval("[hits,a.offsetWidth]").unwrap(),json!([[false],512]));
    assert_eq!(e.eval("__stasisSetViewport(800,500);[a.offsetWidth,getComputedStyle(a).width]").unwrap(),json!([400,"400px"]));
    e.eval("scrollTo(0,1000)").unwrap();
    assert_eq!(e.eval("[hits,scrollY,a.getBoundingClientRect().top]").unwrap(),json!([[false,true],500,400]));
}

#[test]
fn native_utf16_range_geometry_survives_restore_and_reflow() {
    let mut e=create_engine(vec![],system_clock()).unwrap();
    let html="<!doctype html><style>body{margin:0}p{margin:0;width:60px;font-family:monospace;font-size:20px;line-height:24px;font-variant-ligatures:none}</style><p id=a>abcd efgh</p>";
    e.eval(&load_transfer_js(&parse_html_transfer(html,true))).unwrap();
    let original=e.eval("globalThis.a=document.getElementById('a');globalThis.t=a.firstChild;globalThis.r=document.createRange();r.setStart(t,5);r.collapse(true);(()=>{const b=r.getBoundingClientRect();return [b.x,b.y,b.width,b.height]})()").unwrap();
    assert_eq!(original,json!([0,24,0,24]));
    let snap=e.snapshot();
    let mut restored=restore_engine(&[&snap],None,vec![],system_clock()).unwrap();
    assert_eq!(restored.eval("(()=>{const b=r.getBoundingClientRect();return [b.x,b.y,b.width,b.height]})()").unwrap(),original);
    assert_eq!(restored.eval("a.style.width='200px';(()=>{const b=r.getBoundingClientRect();return [b.x,b.y,b.width,b.height,t===a.firstChild,r.startContainer===t]})()").unwrap(),json!([60,0,0,24,true,true]));
}

#[test]
fn dynamic_virtual_viewport_units_reflow() {
    let mut e=create_engine(vec![],system_clock()).unwrap();
    e.eval(&load_transfer_js(&parse_html_transfer("<style>body{margin:0}</style><div id=a style='width:50dvw;height:100dvh'></div><div id=b style='width:20svmin;height:10lvmax'></div>",true))).unwrap();
    assert_eq!(e.eval("__stasisSetViewport(800,500);[document.getElementById('a').clientWidth,document.getElementById('a').clientHeight,document.getElementById('b').clientWidth,document.getElementById('b').clientHeight]").unwrap(),json!([400,500,100,80]));
    assert_eq!(e.eval("__stasisSetViewport(400,700);[document.getElementById('a').clientWidth,document.getElementById('a').clientHeight,document.getElementById('b').clientWidth,document.getElementById('b').clientHeight]").unwrap(),json!([200,700,80,70]));
}
