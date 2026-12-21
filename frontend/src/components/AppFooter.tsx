import { Link } from "react-router-dom";

const AppFooter = () => (
  <footer className="app-footer">
    <Link to="/privacy">Privacy</Link>
    <a href="https://github.com/connorajersch/tireswap">Source on GitHub</a>
  </footer>
);

export default AppFooter;
