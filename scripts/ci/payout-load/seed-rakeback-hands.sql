-- Three raked hands for each player inside the week, in odd cents.
\set ON_ERROR_STOP 1
set client_min_messages=error;
select count(rr.hand('C'||c,'C'||c||'.P'||p,(11.37+c*3.11+p*1.73+n*7.29)::numeric(10,2),rr.ws()+make_interval(days=>n*2,hours=>p)))
 from generate_series(1,6) c, generate_series(1,8) p, generate_series(0,2) n;
