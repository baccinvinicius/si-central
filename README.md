# Central SI Digital

Sistema interno da SI Digital em `cliente.sidigital.group`: cadastro de clientes (novos e antigos), concorrentes e, em seguida, a inteligência de criativos.

## Segurança
- O acesso passa pelo Cloudflare Access. O Worker confere o token do Access em toda requisição e recusa quem não tem token válido.
- Só entra quem está cadastrado na tabela `users`. O primeiro administrador geral é criado a partir de `BOOTSTRAP_ADMIN`.
- Todo dado pertence a uma agência (`agency_id`), e cada consulta é filtrada por ela.
- Toda criação, edição e remoção vai para `audit_log`, com e-mail, IP e país.
- Cabeçalhos de segurança rígidos (CSP sem scripts de terceiros, sem iframes, sem cache).

## Publicação
Cada envio para `main` aplica as migrações do banco e publica o Worker (`npm run deploy`).
