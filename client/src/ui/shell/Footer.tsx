import { Link } from 'react-router-dom';

/** Bid-Bison's footer (modules/layout/footer): copyright on the left, About / Support on the right. */
export function Footer({ supportTo }: { supportTo?: string }) {
  return (
    <footer id="kt_app_footer" className="app-footer pb-3">
      <div className="app-container container-fluid d-flex flex-column flex-md-row flex-center flex-md-stack">
        <div className="text-gray-700 order-2 order-md-1">
          <span className="fw-semibold me-0">Copyright ©</span>
          <span className="text-primary fw-bolder text-hover-primary mx-1">Refunzo</span>
          <span className="fw-semibold me-1"> {new Date().getFullYear()}. All rights reserved.</span>
        </div>
        <ul className="menu menu-gray-600 menu-hover-primary fw-semibold order-1">
          <li className="menu-item"><a href="https://www.estorefactory.com/" className="menu-link px-2">About</a></li>
          {supportTo && <li className="menu-item"><Link to={supportTo} className="menu-link px-2">Support</Link></li>}
        </ul>
      </div>
    </footer>
  );
}
