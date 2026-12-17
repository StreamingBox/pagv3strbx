module.exports = {
    id: "072_sport_tv_ds_catalog_copy",
    name: "Refresh Sport TV DS catalog copy",
    async up({ query }) {
        await query("UPDATE platforms SET product_details = ? WHERE slug = 'sport-tv-ds' AND product_details = ?",
            ["Disfruta Win Sports en vivo y sigue el fútbol que te apasiona con Sport TV DS. Acceso mensual para 1 dispositivo.",
                "¿Quieres ver tu canal deportivo de Win Sport? Aquí lo podrás ver."]);
    },
};
