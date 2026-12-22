CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Cria banco separado para testes automatizados
SELECT 'CREATE DATABASE ponto_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'ponto_test')\gexec

\connect ponto_test
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
