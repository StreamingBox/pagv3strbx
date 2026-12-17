module.exports = {
    id: "071_sport_tv_ds_description",
    name: "Update Sport TV DS catalog description",
    async up({ query }) {
        await query("UPDATE platforms SET product_details = ? WHERE slug = 'sport-tv-ds'",
            ["¿Quieres ver tu canal deportivo de Win Sport? Aquí lo podrás ver."]);
    },
};
