"use client";

import { Dashboard } from "./Dashboard";
import { KnowledgeDashboard } from "./KnowledgeDashboard";
import { type AppSurface, UnifiedProjectProvider, useUnifiedProject } from "./UnifiedProjectContext";
import styles from "./RlmAgentObservatoryApp.module.css";

function UnifiedSurfaces() {
  const { activeSurface } = useUnifiedProject();
  return (
    <div className={styles.app}>
      <div className={styles.surface} hidden={activeSurface !== "overview"}><Dashboard /></div>
      <div className={styles.surface} hidden={activeSurface !== "knowledge"}><KnowledgeDashboard /></div>
    </div>
  );
}

export function RlmAgentObservatoryApp({ initialSurface = "overview" }: { initialSurface?: AppSurface }) {
  return <UnifiedProjectProvider initialSurface={initialSurface}><UnifiedSurfaces /></UnifiedProjectProvider>;
}

export default RlmAgentObservatoryApp;
