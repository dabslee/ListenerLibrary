// Fallback for unknown SPA routes.

import { Link } from 'react-router';

export default function NotFoundPage() {
  return (
    <div className="text-center py-5">
      <h1 className="display-4">404</h1>
      <p className="lead">Page not found.</p>
      <p className="text-muted">The page you were looking for doesn't exist or has moved.</p>
      <Link to="/" className="btn btn-primary">
        <i className="fas fa-home me-2"></i>Back to your library
      </Link>
    </div>
  );
}
