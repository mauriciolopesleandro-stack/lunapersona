# Precos da Cleuza antes do teste "um pacote so" (18/12/2026)

Teste de 7 dias (18/12 a 25/12): no bot so o VIP completo por R$ 4,99, com o
Bonus surpresa por + R$ 2,50 (pergunta do "leva tambem"). Ensaio e Album
continuam ativos (o VIP recebe as fotos deles), so saem do menu pela chave
kv `cleuza:so-vende`.

## Como era (para voltar)
| Pacote | id | Preco | Estrelas |
|---|---|---|---|
| Ensaio | 2ca65f84-9092-43fb-b7e2-881b822a5af1 | R$ 7,90 | 120 |
| Album VIP sem censura | 56076086-f928-46d8-aadc-fa39faf48976 | R$ 12,90 | 200 |
| VIP completo | f3d6f74e-b4e1-436c-a574-b823e61b40c6 | R$ 19,90 | 310 |
| Bonus surpresa (extra do VIP) | c7ef9a88-f493-493c-8656-eae40ec51ed0 | R$ 6,90 | 105 (fixo no codigo) |

Promocao de fim de semana (`cleuza:promo`, estava LIGADA, sab/dom):
VIP R$ 14,90 / 235 estrelas, Album R$ 7,99 / 125, Ensaio R$ 3,99 / 65.

Plataformas (mudadas no mesmo dia, pedido dele):
- Privacy: R$ 19,90 -> R$ 14,90/mes (minimo da Privacy). Trimestral 15%, semestral 25%.
- Fanvue: US$ 7,99 -> US$ 3,99/mes (minimo da Fanvue).
- Botoes do bot: kv `cleuza:privacy-preco` = "R$ 14,90/mês", `cleuza:fanvue-preco` = "$3.99/month".

## Para voltar ao normal
1. Apagar a chave kv `cleuza:so-vende` (menu volta a mostrar todos).
2. VIP `price_cents` 1990, Bonus 690 (tabela sales_products).
3. `cleuza:stars` VIP 310; `cleuza:promo` enabled true.
