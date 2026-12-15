# Segurança

## Como relatar uma vulnerabilidade

Não abra uma issue pública. Use **Security → Report a vulnerability** neste repositório (relato privado do GitHub) e descreva o problema, como reproduzir e o impacto.

## Boas práticas ao implantar

- Nunca versione o arquivo `.env` nem a pasta `data/` (já estão no `.gitignore`). Eles contêm senhas, chaves e os dados das empresas.
- Troque a senha inicial do administrador da plataforma no primeiro login (o sistema exige).
- Em produção, sirva por **HTTPS** e defina `COOKIE_SECURE=true`.
- Guarde `ANTHROPIC_API_KEY` e `SMTP_PASS` como segredos do ambiente de hospedagem, não no código.
- Faça backup regular de `data/atas.db`.
