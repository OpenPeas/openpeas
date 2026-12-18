/*
 * Mosquitto plugin: these user names may only log in on the internal listener.
 * It is attached to the WebSocket listener used by devices (8083, exposed through the reverse proxy), ahead of the dynamic security plugin:
 * a user name on the list (the broker admin identity and the account service's own identity) is always rejected; any other user name is deferred to the next plugin (dynamic security).
 * It is not attached to the internal port 1883. The list is given by plugin_opt_usernames, comma separated.
 * Built by deploy/broker/Dockerfile; configuration is in services/account/scripts/broker-setup.sh.
 */
#include <stdlib.h>
#include <string.h>
#include <mosquitto/broker.h>
#include <mosquitto/broker_plugin.h>

MOSQUITTO_PLUGIN_DECLARE_VERSION(5);

#define MAX_NAMES 8

struct names {
	char *list[MAX_NAMES];
	int count;
};

static mosquitto_plugin_id_t *plugin_id = NULL;
static struct names names;

static int on_basic_auth(int event, void *event_data, void *userdata)
{
	struct mosquitto_evt_basic_auth *ed = event_data;
	struct names *n = userdata;
	int i;

	(void)event;
	if(ed->username == NULL){
		return MOSQ_ERR_PLUGIN_DEFER;
	}
	for(i = 0; i < n->count; i++){
		if(strcmp(ed->username, n->list[i]) == 0){
			mosquitto_log_printf(MOSQ_LOG_WARNING, "pp_internal_only: an internal identity tried to log in on this listener, rejected");
			return MOSQ_ERR_AUTH;
		}
	}
	return MOSQ_ERR_PLUGIN_DEFER;
}

int mosquitto_plugin_init(mosquitto_plugin_id_t *identifier, void **userdata, struct mosquitto_opt *options, int option_count)
{
	int i;
	char *copy, *tok, *save = NULL;

	plugin_id = identifier;
	memset(&names, 0, sizeof(names));
	for(i = 0; i < option_count; i++){
		if(strcmp(options[i].key, "usernames") != 0){
			continue;
		}
		copy = strdup(options[i].value);
		if(copy == NULL){
			return MOSQ_ERR_NOMEM;
		}
		for(tok = strtok_r(copy, ",", &save); tok != NULL; tok = strtok_r(NULL, ",", &save)){
			char *end;
			/* Trim leading and trailing spaces: the spaces in "pp-admin, account-service" must not become part of a name (it would then fail to block it) */
			while(*tok == ' ' || *tok == '\t'){
				tok++;
			}
			end = tok + strlen(tok);
			while(end > tok && (end[-1] == ' ' || end[-1] == '\t')){
				*--end = '\0';
			}
			if(*tok == '\0'){
				continue;
			}
			if(names.count >= MAX_NAMES){
				/* Do not silently truncate an over-long list (a truncated name would no longer be blocked); fail to start instead */
				mosquitto_log_printf(MOSQ_LOG_ERR, "pp_internal_only: plugin_opt_usernames has more than %d names, refusing to start", MAX_NAMES);
				free(copy);
				return MOSQ_ERR_INVAL;
			}
			names.list[names.count] = strdup(tok);
			if(names.list[names.count] == NULL){
				free(copy);
				return MOSQ_ERR_NOMEM;
			}
			names.count++;
		}
		free(copy);
	}
	if(names.count == 0){
		mosquitto_log_printf(MOSQ_LOG_ERR, "pp_internal_only: plugin_opt_usernames is not set, refusing to start");
		return MOSQ_ERR_INVAL;
	}
	*userdata = &names;
	return mosquitto_callback_register(plugin_id, MOSQ_EVT_BASIC_AUTH, on_basic_auth, NULL, &names);
}

int mosquitto_plugin_cleanup(void *userdata, struct mosquitto_opt *options, int option_count)
{
	int i;
	struct names *n = userdata;

	(void)options;
	(void)option_count;
	mosquitto_callback_unregister(plugin_id, MOSQ_EVT_BASIC_AUTH, on_basic_auth, NULL);
	if(n){
		for(i = 0; i < n->count; i++){
			free(n->list[i]);
		}
		n->count = 0;
	}
	return MOSQ_ERR_SUCCESS;
}
