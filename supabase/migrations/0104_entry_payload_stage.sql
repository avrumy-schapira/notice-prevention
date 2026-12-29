-- Enter in UltraTax jobs: the payload the agent gets always has "stage" (extension / return);
-- UltraTax 2026 locks a client-changed state bank until that state's withdrawal is on for the stage.
do $do$
declare s text; a text := $a$'payload', case when j.payload_enc is not null then bank_dec(j.payload_enc)::jsonb else j.payload end,$a$;
begin
  s := pg_get_functiondef('agent_claim_job(text,text)'::regprocedure);
  if position('jsonb_build_object(''stage'', j.stage)' in s) > 0 then return; end if;
  if position(a in s) = 0 then raise exception 'agent_claim_job payload anchor'; end if;
  execute replace(s, a, $b$'payload', case when j.kind in ('set_bank', 'set_date_filed', 'enter_ultratax')
                    then coalesce(case when j.payload_enc is not null then bank_dec(j.payload_enc)::jsonb else j.payload end, '{}'::jsonb) || jsonb_build_object('stage', j.stage)
                    else case when j.payload_enc is not null then bank_dec(j.payload_enc)::jsonb else j.payload end end,$b$);
end $do$;
