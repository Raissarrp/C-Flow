# GROUP BY e HAVING

- **GROUP BY:** reúne linhas com os mesmos valores nas colunas de agrupamento.
- **HAVING:** aplica uma condição aos grupos calculados.
- **WHERE:** filtra linhas antes do agrupamento.
Exemplo: `GROUP BY cliente_id HAVING COUNT(*) > 3` mantém clientes com quatro ou mais registros.

## Questão 1
Qual cláusula filtra os grupos depois da agregação?
A) FROM
B) WHERE
C) HAVING
D) SELECT
E) ORDER BY
Gabarito: C
Explicação: HAVING filtra grupos. WHERE atua sobre as linhas que chegam ao agrupamento.
