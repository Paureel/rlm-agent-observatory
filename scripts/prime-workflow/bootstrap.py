class _PrimeNativeWorkflow:
    async def claim(self, task_id):
        return await _prime_agent_rlm_module.host_request("workflow.claim", {"task_id": task_id})
    async def complete(self, task_id, summary, attempt_id=None):
        return await _prime_agent_rlm_module.host_request("workflow.complete", {"task_id": task_id, "summary": summary, "attempt_id": attempt_id})
    async def status(self):
        return await _prime_agent_rlm_module.host_request("workflow.status", {})
    async def invalidate(self, task_id, reason):
        return await _prime_agent_rlm_module.host_request("workflow.invalidate", {"task_id": task_id, "reason": reason})
    async def admit(self, role, tasks, trigger):
        return await _prime_agent_rlm_module.host_request("workflow.admit", {"role": role, "tasks": tasks, "trigger": trigger})
    async def recover(self, task_id, reason):
        return await _prime_agent_rlm_module.host_request("workflow.recover", {"task_id": task_id, "reason": reason})
    async def stop(self, role_id, reason):
        return await _prime_agent_rlm_module.host_request("workflow.stop", {"role_id": role_id, "reason": reason})
    async def record_evidence(self, task_id, records):
        return await _prime_agent_rlm_module.host_request("workflow.record_evidence", {"task_id": task_id, "records": records})
    async def evidence(self, entity):
        return await _prime_agent_rlm_module.host_request("workflow.evidence", {"entity": entity})
workflow = _PrimeNativeWorkflow()
