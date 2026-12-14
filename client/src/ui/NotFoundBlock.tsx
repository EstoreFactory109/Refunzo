import { Link } from 'react-router-dom';

/** Bid-Bison's "page not available" block (UnknownPath / route error): centred, h4, muted text, a primary button. */
export function NotFoundBlock({ to, title = 'Page not found', button = 'Go to the start page' }: { to: string; title?: string; button?: string }) {
  return (
    <div className="d-flex flex-column align-items-center justify-content-center text-center mx-auto" style={{ minHeight: '60vh', maxWidth: 440 }}>
      <h4 className="mb-2">{title}</h4>
      <p role="alert" className="text-muted mb-4">Sorry, there's nothing at this address.</p>
      <Link to={to} className="btn btn-primary">{button}</Link>
    </div>
  );
}
