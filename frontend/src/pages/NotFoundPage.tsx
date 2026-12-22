// Fallback for unknown SPA routes.

import { Link } from 'react-router';
import { EmptyState } from '../components/PageParts';

export default function NotFoundPage() {
  return (
    <EmptyState
      icon="fa-compass"
      title="Page not found"
      actions={
        <Link to="/" className="btn btn-primary">
          Back to your library
        </Link>
      }
    >
      The page you were looking for doesn't exist or has moved.
    </EmptyState>
  );
}
