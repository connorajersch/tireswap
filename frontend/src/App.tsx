import { Navigate, Route, Routes } from "react-router-dom";
import { dataMode } from "./api/client";
import AppLayout from "./layout/AppLayout";
import Business from "./pages/Business";
import Home from "./pages/Home";
import Privacy from "./pages/Privacy";
import Province from "./pages/Province";
import Results from "./pages/Results";
import Update from "./pages/Update";

const App = () => {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/results" element={<Results />} />
        <Route path="/business" element={<Business />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/update" element={<Update />} />
        {/* The map lives in AppLayout so it can slide in and out over the tire. */}
        <Route path="/explore" element={null} />
        {dataMode === "static" && (
          <>
            <Route path="/:province" element={<Province />} />
            <Route path="/:province/:city" element={<Results />} />
          </>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
};

export default App;
