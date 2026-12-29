use stasis_x5_engine::*;
use std::time::Instant;

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}
fn main() {
    let host = host_table(vec![]);
    let t = Instant::now();
    let base = create_base_image(host.clone(), system_clock()).unwrap();
    println!("base {} bytes, create {:.1} ms", base.len(), t.elapsed().as_secs_f64() * 1000.0);

    let mut freeze = vec![];
    let mut cold = vec![];
    let mut diff_len = 0;
    for _ in 0..15 {
        let mut tab = fork_engine(&base, host.clone(), system_clock()).unwrap();
        tab.eval("document.body.innerHTML='<button id=b>Go</button>'; globalThis.n=0; document.getElementById('b').onclick=()=>n++").unwrap();
        let t = Instant::now();
        let diff = tab.snapshot();
        freeze.push(t.elapsed().as_secs_f64() * 1000.0);
        diff_len = diff.len();
        let t = Instant::now();
        let mut r = restore_engine(&[&diff], Some(&base), host.clone(), system_clock()).unwrap();
        r.eval("document.getElementById('b').click(); n").unwrap();
        cold.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    println!("small tab diff {} bytes, freeze median {:.2} ms, cold restore+click median {:.2} ms", diff_len, median(freeze), median(cold));
    println!("million-tab projection {:.1} GiB", diff_len as f64 * 1e6 / 1073741824.0);

    let pool = Pool::new(4, host.clone(), system_clock(), Some(base.clone()));
    let t = Instant::now();
    pool.warmup(4).unwrap();
    println!("pool warmup 4: {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    let mut pooled = vec![];
    let mut tab = pool.fork().unwrap();
    tab.eval("globalThis.n=1").unwrap();
    let diff = tab.snapshot();
    tab.dispose();
    for _ in 0..15 {
        let t = Instant::now();
        let mut r = pool.restore(&[&diff]).unwrap();
        r.eval("n").unwrap();
        pooled.push(t.elapsed().as_secs_f64() * 1000.0);
        r.dispose();
    }
    println!("pool stats {:?}", pool.stats()); println!("pooled restore median {:.2} ms", median(pooled));
}
