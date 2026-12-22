import { Link } from 'react-router';

export function BrandMark() {
  return (
    <span className="brand-mark">
      <img src="/static/images/logo.png" alt="" />
    </span>
  );
}

export default function Brand() {
  return (
    <Link to="/" className="brand">
      <BrandMark />
      ListenerLibrary
    </Link>
  );
}
