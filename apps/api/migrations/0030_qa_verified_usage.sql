-- One-time correction for the five approved Bergen QA analyses only.
-- Match the original usage signatures, require the entire unique set, and
-- leave already priced rows, unknown costs and all other projects alone.
WITH approved(cost, inputs, outputs) AS (
  VALUES (35497250,14775,3406), (26026750,12170,2163), (25265500,11781,2108),
         (340578750,223291,12296), (24481750,11298,2072)
), candidates AS (
  SELECT j.id, a.cost
  FROM ai_jobs j JOIN ai_usage u ON u.job_id = j.id
  JOIN floors f ON f.id = j.floor_id
  JOIN approved a ON (u.provider_cost_nano_usd,u.input_tokens,u.output_tokens) = (a.cost,a.inputs,a.outputs)
  WHERE f.project_id = '92730d46-caac-48c0-80dd-e16eeabe997a'
    AND j.status = 'succeeded' AND j.charge_nano_usd = 0 AND u.complete = false
)
UPDATE ai_jobs j SET charge_nano_usd = round(c.cost::numeric * 1.30)::bigint
FROM candidates c
WHERE j.id = c.id AND j.charge_nano_usd = 0
  AND (SELECT count(*) = 5 AND count(DISTINCT cost) = 5 FROM candidates);
