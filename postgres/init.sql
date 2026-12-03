-- One database and user for the OpenBao cluster, whose pods are on both sites. OpenBao creates
-- its tables (openbao_kv_store, openbao_ha_locks) on first start. Lab password: this Postgres
-- only listens on the lab network and 127.0.0.1.
CREATE USER bao PASSWORD 'bao-lab';
CREATE DATABASE bao OWNER bao;
