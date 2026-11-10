import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { DialogHost } from "./ui/dialog";
import { ToastHost } from "./ui/toast";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
    <DialogHost />
    <ToastHost />
  </React.StrictMode>
);
