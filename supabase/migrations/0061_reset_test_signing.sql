-- 0061: Restart test also clears signing (DocuSign envelope and status); uploaded forms stay
do $d$ declare s text := pg_get_functiondef('reset_test_filing(uuid)'::regprocedure); begin
  if position($o$ultratax_entered_at = null
   where id = p_filing;$o$ in s) = 0 then raise exception 'reset_test_filing anchor'; end if;
  s := replace(s, $o$ultratax_entered_at = null
   where id = p_filing;$o$, $n$ultratax_entered_at = null,
         sign_status = 'not_sent', ds_envelope_id = null, sign_sent_at = null, signed_at = null, sign_error = null
   where id = p_filing;$n$);
  execute s;
end $d$;
