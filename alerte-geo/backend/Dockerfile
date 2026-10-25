FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

# Dépendances de production uniquement, strictement celles du lockfile.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node . .

# Points de montage des volumes (pièces jointes, comptes MQTT) : créés au nom de
# l'utilisateur node, pour qu'un volume neuf hérite de ces droits d'écriture.
RUN mkdir -p /app/uploads /mqtt-auth && chown node:node /app/uploads /mqtt-auth

# Le serveur ne tourne pas en root.
USER node

EXPOSE 3000

# Migrations en attente, puis serveur.
CMD ["sh", "-c", "node src/config/migrer.js && exec node src/server.js"]
