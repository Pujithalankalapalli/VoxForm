import { Link } from "react-router-dom";

export default function NotFoundPage() {
  return (
    <section className="panel">
      <h1>Page not found</h1>
      <p>The route you requested does not exist in the current VoxForm frontend.</p>
      <Link className="solid-btn" to="/">
        Return Home
      </Link>
    </section>
  );
}
