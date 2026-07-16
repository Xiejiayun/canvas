const milestones = [
  "Reliable board editing",
  "Selection-aware Agent candidates",
  "Collaborative recovery and undo",
];

export function App() {
  return (
    <main className="product-shell">
      <section className="hero" aria-labelledby="product-title">
        <div className="eyebrow">Societas Canvas</div>
        <h1 id="product-title">A shared canvas for people and Agents.</h1>
        <p className="hero-copy">
          The product shell is ready. Domain contracts, direct manipulation, and
          candidate-based Agent editing arrive in the next implementation phases.
        </p>
        <div className="status-row" aria-label="Product scaffold status">
          <span className="status-dot" aria-hidden="true" />
          <span>Phase 0 scaffold online</span>
        </div>
      </section>

      <section className="milestone-grid" aria-label="Planned product milestones">
        {milestones.map((milestone, index) => (
          <article className="milestone-card" key={milestone}>
            <span className="milestone-number">0{index + 1}</span>
            <h2>{milestone}</h2>
            <p>Contract-first, testable, and designed for safe incremental delivery.</p>
          </article>
        ))}
      </section>
    </main>
  );
}
