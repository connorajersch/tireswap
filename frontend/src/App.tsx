import { Navigate, Route, Routes } from "react-router-dom";
import AppLayout from "./layout/AppLayout";
import Home from "./pages/Home";
import Privacy from "./pages/Privacy";
import Results from "./pages/Results";
import Update from "./pages/Update";

const App = () => {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/results" element={<Results />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/update" element={<Update />} />
        {/* The map lives in AppLayout so it can slide in and out over the tire. */}
        <Route path="/explore" element={null} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
};

export default App;
