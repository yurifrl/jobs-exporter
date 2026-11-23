import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import "./pages/cv/cv.css";

const root = document.getElementById("root");
if (root === null) {
	throw new Error("No #root element");
}
createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
