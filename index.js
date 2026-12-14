import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ChannelType,
	Client,
	Events,
	GatewayIntentBits,
	PermissionFlagsBits,
	REST,
	Routes,
	SlashCommandBuilder,
} from "discord.js";
import express from "express";
import crypto from "crypto";

const TOKEN = process.env.DISCORD_TOKEN?.trim();
const PORT = Number(process.env.PORT || 3000);
const TICKET_PREFIX = (process.env.TICKET_PREFIX || "ticket-").toLowerCase();

if (!TOKEN) {
	console.error("DISCORD_TOKEN 환경 변수를 설정하세요.");
	process.exit(1);
}

process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));
process.on("uncaughtException", (err) => console.error("uncaughtException:", err));

const issuedKeys = new Map();
const openTicketButtonId = "open-ticket";

function generateKey() {
	let key;
	do {
		key = `poopping${crypto.randomInt(100000, 99999999)}`;
	} while (issuedKeys.has(key));
	return key;
}

const commands = [
	new SlashCommandBuilder()
		.setName("ticket-panel")
		.setDescription("이 채널에 티켓 생성 버튼을 게시합니다.")
		.setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
	new SlashCommandBuilder()
		.setName("create-key")
		.setDescription("현재 티켓 채널에 키를 수동 발급합니다.")
		.setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
].map((command) => command.toJSON());

const rest = new REST({ version: "10" }).setToken(TOKEN);

async function registerGuildCommands(guild) {
	await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), {
		body: commands,
	});
	console.log(`Slash commands registered in ${guild.name}`);
}

const app = express();
app.use(express.json());

// Render 헬스체크 및 UptimeRobot 핑용
app.get("/", (_req, res) => {
	res.status(200).json({ status: "ok", activeKeys: issuedKeys.size });
});

app.post("/api/verify", (req, res) => {
	const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
	if (!key || !issuedKeys.has(key)) {
		return res.json({ valid: false, reason: "invalid_key" });
	}
	const meta = issuedKeys.get(key);
	if (meta.used && meta.hwid && req.body?.hwid && meta.hwid !== String(req.body.hwid)) {
		return res.json({ valid: false, reason: "hwid_mismatch" });
	}
	if (!meta.used && req.body?.hwid) {
		meta.used = true;
		meta.hwid = String(req.body.hwid);
	}
	return res.json({ valid: true });
});

app.listen(PORT, "0.0.0.0", () => console.log(`Key API listening on :${PORT}`));

const client = new Client({
	intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, async (c) => {
	console.log(`Logged in as ${c.user.tag}`);
	for (const guild of c.guilds.cache.values()) {
		try {
			await registerGuildCommands(guild);
		} catch (err) {
			console.error(`Failed to register commands in ${guild.name}:`, err);
		}
	}
});

client.on(Events.GuildCreate, (guild) => {
	if (!client.user) return;
	registerGuildCommands(guild).catch((err) => {
		console.error(`Failed to register commands in ${guild.name}:`, err);
	});
});

client.on(Events.InteractionCreate, async (interaction) => {
	try {
		if (interaction.isChatInputCommand()) {
			if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
				await interaction.reply({ content: "관리자만 사용할 수 있습니다.", ephemeral: true });
				return;
			}

			if (interaction.commandName === "ticket-panel") {
				if (interaction.channel?.type !== ChannelType.GuildText) {
					await interaction.reply({ content: "일반 텍스트 채널에서 실행해 주세요.", ephemeral: true });
					return;
				}

				const row = new ActionRowBuilder().addComponents(
					new ButtonBuilder()
						.setCustomId(openTicketButtonId)
						.setLabel("키 발급 티켓 열기")
						.setStyle(ButtonStyle.Primary),
				);
				await interaction.channel.send({
					content: "아래 버튼을 누르면 티켓 채널이 생성되고 키가 즉시 발급됩니다.",
					components: [row],
				});
				await interaction.reply({ content: "티켓 패널을 게시했습니다.", ephemeral: true });
				return;
			}

			if (interaction.commandName === "create-key") {
				const channel = interaction.channel;
				if (
					channel?.type !== ChannelType.GuildText ||
					!channel.name.toLowerCase().startsWith(TICKET_PREFIX)
				) {
					await interaction.reply({
						content: "ticket- 채널에서만 사용할 수 있습니다.",
						ephemeral: true,
					});
					return;
				}

				const key = generateKey();
				issuedKeys.set(key, {
					channelId: channel.id,
					createdAt: Date.now(),
					used: false,
					hwid: null,
				});
				await interaction.reply(`발급된 키: \`${key}\``);
				return;
			}
		}

		if (interaction.isButton() && interaction.customId === openTicketButtonId) {
			const guild = interaction.guild;
			if (!guild) {
				await interaction.reply({ content: "서버 안에서만 사용할 수 있습니다.", ephemeral: true });
				return;
			}

			let channelName;
			do {
				channelName = `${TICKET_PREFIX}${crypto.randomInt(100000, 1000000)}`;
			} while (guild.channels.cache.some((channel) => channel.name === channelName));

			const ticketChannel = await guild.channels.create({
				name: channelName,
				type: ChannelType.GuildText,
				permissionOverwrites: [
					{
						id: guild.roles.everyone.id,
						deny: [PermissionFlagsBits.ViewChannel],
					},
					{
						id: interaction.user.id,
						allow: [
							PermissionFlagsBits.ViewChannel,
							PermissionFlagsBits.SendMessages,
							PermissionFlagsBits.ReadMessageHistory,
						],
					},
					{
						id: client.user.id,
						allow: [
							PermissionFlagsBits.ViewChannel,
							PermissionFlagsBits.SendMessages,
							PermissionFlagsBits.ReadMessageHistory,
							PermissionFlagsBits.ManageChannels,
						],
					},
				],
			});

			const key = generateKey();
			issuedKeys.set(key, {
				channelId: ticketChannel.id,
				createdAt: Date.now(),
				used: false,
				hwid: null,
			});

			await ticketChannel.send(
				`<@${interaction.user.id}> 티켓이 생성되었습니다.\n발급된 키: \`${key}\``,
			);
			await interaction.reply({
				content: `티켓 채널이 생성되었습니다: ${ticketChannel}`,
				ephemeral: true,
			});
		}
	} catch (err) {
		console.error("Interaction failed:", err);
		try {
			const response = {
				content: "요청 처리 실패. 봇 권한(채널 관리)을 확인해 주세요.",
				ephemeral: true,
			};
			if (interaction.replied || interaction.deferred) {
				await interaction.followUp(response);
			} else {
				await interaction.reply(response);
			}
		} catch {}
	}
});

client.login(TOKEN).catch((err) => {
	console.error("Login failed:", err);
	process.exit(1);
});