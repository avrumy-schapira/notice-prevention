-- Managers send client emails too: they can also cancel a client link
do $do$
declare s text;
begin
  s := pg_get_functiondef('cancel_client_link(text)'::regprocedure);
  if position('''manager''' in s) > 0 then return; end if;  -- already done
  if position($o$if my_role() is distinct from 'admin' then raise exception 'Only the admin can cancel a client link.'; end if;$o$ in s) = 0 then raise exception 'cancel_client_link anchor'; end if;
  s := replace(s, $o$if my_role() is distinct from 'admin' then raise exception 'Only the admin can cancel a client link.'; end if;$o$,
                  $n$if coalesce(my_role()::text, '') not in ('admin', 'manager') then raise exception 'Only the admin and managers can cancel a client link.'; end if;$n$);
  execute s;
end $do$;
