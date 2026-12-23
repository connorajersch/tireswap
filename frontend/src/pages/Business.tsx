import { useEffect } from "react";
import BusinessInfo from "../components/BusinessInfo";
import { BUSINESS_TITLE } from "../lib/cityPages";

const Business = () => {
  useEffect(() => {
    document.title = BUSINESS_TITLE;
  }, []);

  return <BusinessInfo />;
};

export default Business;
