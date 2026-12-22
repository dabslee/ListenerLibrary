// Fallback for unknown SPA routes.

import { Link } from 'react-router';
import { EmptyState } from '../components/PageParts';

export default function NotFoundPage() {
  return (
    <EmptyState
      isPage
      icon="fa-compass"
      title="Page not found"
      actions={
        <Link to="/" className="btn btn-primary">
          Go home
        </Link>
      }
    >
      This page doesn't exist or has moved.
    </EmptyState>
  );
}
