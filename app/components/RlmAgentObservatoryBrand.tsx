import styles from "./RlmAgentObservatoryBrand.module.css";

export function RlmAgentObservatoryBrand() {
  return (
    <div className={styles.brand} aria-label="RLM Agent Observatory">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/rlm-agent-observatory.svg" alt="" />
      <span className={styles.copy}>
        <b>RLM AGENT OBSERVATORY</b>
      </span>
    </div>
  );
}

export default RlmAgentObservatoryBrand;
