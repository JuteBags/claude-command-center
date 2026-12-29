//! The command line (a console program, so shells can wait for it and read it).
#[tokio::main(flavor = "current_thread")]
async fn main() {
    if let Err(e) = ccc_link::cli::main(std::env::args().skip(1).collect()).await {
        eprintln!("ccc-link: {e}");
        std::process::exit(1);
    }
}
