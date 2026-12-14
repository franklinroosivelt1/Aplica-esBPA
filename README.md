# Aplicações BPA

Aplicativo web/PWA de campo com sete módulos: Foto Georreferenciada, Mapas
Georreferenciados, Cubagem de Madeiras, Validar DOF, Buscar Mandado de
Prisão, Fotos em PDF e Bloco de Notas.

Versão atual: **1.2.0** (ver `src/utils/appInfo.ts` e `package.json`).

## Requisito de interface (Franklin, 12/12/2026)

A tela do smartphone **não informa estado online/offline**: não há tela,
banner, selo ou indicador de conectividade na interface. O funcionamento
sem internet é garantido por dentro (cache do PWA, dados locais e cache
automático das áreas de mapa visualizadas) e conferido em testes. A única exceção é o retorno de uma
ação específica que exige internet e não pôde ser concluída (ex.: tentar
abrir a consulta do IBAMA ou o Portal BNMP sem conexão mostra o erro
daquela ação). O aviso de nova versão do aplicativo (atualização
confirmada pelo usuário) permanece, pois não é indicador de conectividade.
Selos de segurança também permanecem: base CAR demonstrativa
não oficial, GeoPDF posicionado manualmente, idade da base de mandados e
precisão/idade do GPS na câmera.

## O que funciona sem internet (após instalar/abrir uma vez com internet)

| Módulo | Sem internet | Observação |
|---|---|---|
| Foto Georreferenciada | Sim | Precisa de permissão de câmera/GPS do aparelho. |
| Mapas Georreferenciados | Parcial | Camadas, mapas importados, pontos e trilhas salvos abrem. Abre direto no Google Satélite; toda área visualizada fica automaticamente em cache no aparelho (sem botão) e reabre sem internet nos zooms vistos. Área nunca vista exige internet na primeira visualização. |
| Cubagem de Madeiras | Sim | Registros ficam no aparelho, sem limite silencioso. |
| Validar DOF | Não | É atalho para a consulta oficial do IBAMA; exige internet. |
| Buscar Mandado de Prisão | Parcial | Busca nos PDFs já importados funciona; o Portal BNMP exige internet. Confira a data da base importada. |
| Fotos em PDF | Sim | Rascunho é salvo e restaurado no aparelho. |
| Bloco de Notas | Sim | Anotações de texto livre salvas no aparelho. |

A primeira instalação/abertura do PWA exige internet para baixar o
aplicativo. Atualizações baixam em segundo plano e só são aplicadas quando
o usuário confirma em "Atualizar agora" — a versão atual continua
funcionando até lá.

## Desenvolvimento

```bash
npm install
npm run dev     # desenvolvimento
npm run lint    # tsc --noEmit
npm test        # testes automatizados (node:test via tsx, em tests/)
npm run build   # gera dist/ com PWA (precache)
```

Os dados ficam no aparelho (localStorage/IndexedDB por módulo), sem
servidor próprio. Mandados importados são gravados criptografados
(AES-GCM, chave do aparelho) no IndexedDB.
