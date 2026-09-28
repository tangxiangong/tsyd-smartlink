import type { Locale } from "./i18n";

export const companyContact = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
};

export const helpTopicIds = ["start", "bluetooth", "wifi", "serial", "monitor", "history", "troubleshooting", "support"] as const;
export type HelpTopicId = typeof helpTopicIds[number];
type HelpSection = { title: string; paragraphs?: string[]; steps?: string[] };
export type HelpTopic = { title: string; intro: string; sections: HelpSection[] };
type HelpContent = {
  title: string; contents: string; copy: string; copied: string; copyFailed: string;
  phone: string; website: string; email: string;
  topics: Record<HelpTopicId, HelpTopic>;
};

export const helpContent: Record<Locale, HelpContent> = {
  "zh-CN": {
    title: "SmartLink 帮助", contents: "帮助目录", copy: "复制", copied: "已复制",
    copyFailed: "复制失败，请选中联系方式后手动复制。", phone: "电话", website: "官网", email: "邮箱",
    topics: {
      start: {
        title: "开始使用", intro: "连接设备、查看状态，并读取和导出设备历史记录。此指南随应用提供，无需联网。",
        sections: [
          { title: "选择连接方式", paragraphs: ["蓝牙适合连接附近支持无线通信的设备；Wi-Fi 用于连接同一局域网内的设备。首次使用 Wi-Fi 时，可以通过 BLE 或设备热点配网。", "串口用于输液泵、注射泵的历史记录读取与导出，不提供实时监护。可用功能取决于设备型号、固件和电脑能力。"] },
          { title: "第一次连接", steps: ["在“设备”页点击“添加”，选择连接方式。", "选择目标设备，核对设备编号或名称，并按提示输入设备 PIN 或连接密码。", "连接成功后，在左侧已连接设备列表中选择设备，打开对应工作区。"] },
          { title: "管理设备", paragraphs: ["可以在侧栏切换已连接设备。“断开”结束当前连接；“忘记设备”还会删除保存的信任关系、配对凭据或网络地址，下次需要重新添加。", "语言和外观可在“设置”中切换。“设置”中的帮助入口和 macOS“帮助”菜单打开同一份指南。"] },
        ],
      },
      bluetooth: {
        title: "蓝牙连接", intro: "准备设备 PIN，开启电脑蓝牙，并允许 SmartLink 访问蓝牙。",
        sections: [
          { title: "配对与连接", steps: ["在“添加设备”中选择蓝牙，点击“扫描”。", "选择目标设备，核对名称或编号。首次配对时填写设备 PIN 和设备别名。", "需要下次快速连接时，勾选“信任此设备”；应用会安全保存 PIN。", "点击“配对并连接”，等待认证完成。连接成功后，设备会出现在已连接设备列表中。"] },
          { title: "再次连接", paragraphs: ["在“已信任设备”中选择设备并连接。如果提示需要重新验证 PIN，重新输入设备当前 PIN。", "设备被其他客户端占用时，先断开另一个客户端。找不到设备或连接失败时，参阅“连接故障排查”中的蓝牙部分。"] },
        ],
      },
      wifi: {
        title: "Wi-Fi 连接与配网", intro: "电脑和设备需要处于能够相互访问的局域网。配网时使用设备支持的 2.4 GHz Wi-Fi。",
        sections: [
          { title: "设备已经入网", steps: ["在“添加设备”中选择 Wi-Fi，查看“同一网络中的设备”。", "扫描并选择目标设备。首次连接时，按提示输入设备 PIN 和本地别名。", "等待连接完成，再从已连接设备列表打开设备。"] },
          { title: "设备尚未入网", steps: ["先将电脑连接到目标 Wi-Fi，核对界面显示的“当前电脑网络”。", "选择可用的“BLE”或“热点”配网方式。BLE 需要电脑蓝牙可用；热点方式需要设备处于热点模式。", "扫描并选择目标设备，按提示输入设备 PIN。若系统请求访问已保存的 Wi-Fi 凭据，允许本次访问。", "等待设备接入目标网络。热点配网还需要等待电脑恢复原网络，随后应用连接设备。"] },
          { title: "配网没有完成", paragraphs: ["灰色的配网方式会显示不可用原因。根据界面提示检查网络接口、系统权限或网络频段。", "多个未编号设备出现同名热点时，只保留目标设备处于热点模式，再重新扫描。", "出现“等待电脑恢复原网络”时，检查电脑是否已回到目标 Wi-Fi；不要将设备热点当作最终使用的局域网。"] },
        ],
      },
      serial: {
        title: "串口读取历史", intro: "串口支持输液泵和注射泵的历史记录读取与导出。连接成功后直接进入历史记录工作区。",
        sections: [
          { title: "连接步骤", steps: ["使用与设备接口匹配的连接线或适配器连接电脑和设备。", "在“添加设备”中选择“串口”，展开端口列表，选择对应端口。", "选择“输液泵”或“注射泵”，输入设备连接密码，然后点击“连接”。", "等待设备类型和密码验证完成，查看历史记录或点击“导出”。"] },
          { title: "没有端口或连接超时", paragraphs: ["重新插接连接线后，再次展开端口列表以刷新。若仍无端口，检查操作系统是否识别适配器，以及适配器所需驱动是否已安装。", "关闭占用该端口的其他串口软件，核对端口、设备类型和连接密码后重试。", "串口工作区没有监护、电池等实时数据，这不表示连接失败。"] },
        ],
      },
      monitor: {
        title: "实时数据与报警", intro: "无线连接成功后，在设备工作区查看该型号支持的监护数据、设备信息和日志。",
        sections: [
          { title: "查看设备状态", steps: ["从侧栏选择要查看的设备，确认工作区标题中的名称和型号。", "打开“监护”查看运行状态和实时指标；打开“设备”查看设备信息。", "查看其他设备时，在侧栏切换。各设备的数据和历史记录分别显示。"] },
          { title: "如何理解 --", paragraphs: ["“--”表示数据未知、尚未收到或设备未提供有效值，不代表数值为零。等待设备上报，并检查当前连接状态。", "连接中断或提示实时流不可用时，先恢复连接，再确认数据是否恢复更新。串口连接仅提供历史记录。"] },
          { title: "实时报警与历史日志", paragraphs: ["实时报警展示本次连接期间收到的故障与警告；设备保存的历史事件在“日志”中读取。二者的时间范围不同。", "清除界面中的报警记录或关闭提示，不等于解除设备故障，也不会清除设备历史日志。"] },
        ],
      },
      history: {
        title: "历史记录与导出", intro: "从设备读取历史记录，并保存为 CSV、TXT 或 Excel（XLSX）文件。",
        sections: [
          { title: "读取与筛选", steps: ["无线连接进入设备的“日志”页；串口连接直接进入历史记录工作区。", "点击刷新读取记录。若页面提供筛选项，可按关键词、日期、级别等条件筛选，并通过翻页查看结果。", "没有匹配记录时，清除筛选后重试。注射泵历史页不提供筛选项。"] },
          { title: "导出文件", steps: ["点击“导出”，选择 CSV、TXT 或 XLSX，再选择保存位置。", "提供筛选的页面会导出当前条件下的完整设备历史，而不是仅导出当前页；无筛选的页面导出该设备全部日志。", "保持设备连接，等待显示“导出完成”。进度面板可最小化，点击后可再次展开。"] },
          { title: "暂停、中断与失败", paragraphs: ["需要稍后继续时，点击“暂停”，等待当前记录块处理完成，再使用“继续”。断开连接后，需要重新连接同一设备，再手动继续导出。", "若提示设备日志发生变化，需要重新导出；若无法写入文件，检查保存位置权限和磁盘空间。", "“设置”中的“软件日志”是应用诊断信息，与设备历史记录不同。删除应用缓存不会删除设备中的历史记录。"] },
        ],
      },
      troubleshooting: {
        title: "连接故障排查", intro: "先记录界面中的具体错误，再按连接方式检查。",
        sections: [
          { title: "蓝牙：搜不到设备或连接失败", steps: ["确认设备已开机、支持蓝牙连接且在连接范围内。", "确认电脑蓝牙开启，并在系统设置中允许 SmartLink 使用蓝牙，然后重新扫描。", "若提示设备被占用，断开其他客户端后重新连接。"] },
          { title: "认证：PIN 或连接密码错误", paragraphs: ["核对目标设备的当前 PIN 或连接密码后重新输入。设备 PIN 与 Wi-Fi 密码用途不同。", "提示 PIN 错误次数过多时，等待 30 秒再重试。已信任设备要求重新验证时，按提示重新配对。"] },
          { title: "Wi-Fi：未发现设备或无法访问", steps: ["确认电脑与设备在同一局域网，设备已获得 IP 地址。", "检查访客网络、客户端隔离或防火墙是否阻止设备发现和连接；需要调整网络时联系网络管理员。", "若提示服务尚未就绪，等待设备联网完成后再扫描；若设备被占用，断开其他客户端。"] },
          { title: "Wi-Fi：配网失败", paragraphs: ["目标网络未找到或频段不支持：确认目标网络开启了 2.4 GHz，且网络名称未隐藏。", "认证或加密方式错误：核对目标 Wi-Fi 凭据，按错误提示检查 WPA2-PSK/AES 或兼容模式。", "无法获得 IP 地址：检查路由器 DHCP 和接入设备数量限制。无法读取电脑网络或凭据：根据系统提示授予所需权限。"] },
          { title: "串口：无端口、类型不匹配或超时", steps: ["检查连接线和适配器是否被系统识别，再展开端口列表刷新。", "核对端口、输液泵或注射泵类型，以及设备连接密码。", "关闭其他占用端口的软件，再次连接。"] },
          { title: "连接中断、数据或历史读取失败", paragraphs: ["确认设备仍在线，恢复蓝牙范围、网络或连接线后重新连接。实时数据保持“--”时，检查设备是否支持并已上报该项数据。", "历史读取失败时先恢复连接，再刷新日志。导出中断后可重新连接同一设备并手动继续；提示历史变化时重新导出。", "仍无法解决时，打开“联系技术支持”，准备错误原文、发生时间和设备信息。"] },
        ],
      },
      support: {
        title: "联系技术支持", intro: "通过以下联系方式联系通盛易达。可复制电话、邮箱或官网地址。",
        sections: [
          { title: "反馈时提供什么", paragraphs: ["提供应用版本、电脑系统版本、设备型号和固件版本，以及使用的连接方式。应用版本在“设置”中查看，无线设备的信息可在设备工作区查看。", "描述操作步骤、发生时间和错误原文；必要时附上错误截图。请勿在反馈中提供设备 PIN、连接密码或 Wi-Fi 密码。"] },
          { title: "需要诊断日志时", steps: ["在“设置”的“软件日志”区域点击“打开文件夹”。", "若技术支持需要更详细的信息，按指导开启“详细诊断日志”，复现问题后关闭；该选项也会在 15 分钟后自动关闭。", "核对文件内容后，通过与技术支持约定的渠道提供相关日志。此帮助窗口不会自动发送任何信息。"] },
        ],
      },
    },
  },
  en: {
    title: "SmartLink Help", contents: "Help contents", copy: "Copy", copied: "Copied",
    copyFailed: "Could not copy. Select the contact details and copy them manually.", phone: "Phone", website: "Website", email: "Email",
    topics: {
      start: {
        title: "Getting started", intro: "Connect devices, view their status, and read or export device history. This guide is bundled with the app and works offline.",
        sections: [
          { title: "Choose a connection", paragraphs: ["Use Bluetooth for nearby devices that support wireless communication, or Wi-Fi for devices on the same local network. For initial Wi-Fi setup, use BLE or the device hotspot.", "Serial connections read and export infusion and syringe pump history; they do not provide live monitoring. Available features depend on the device model, firmware, and computer capabilities."] },
          { title: "Connect for the first time", steps: ["On the Devices page, choose Add and a connection method.", "Select the target device, check its number or name, and enter its PIN or connection password when prompted.", "Once connected, select the device in the sidebar to open its workspace."] },
          { title: "Manage devices", paragraphs: ["Switch between connected devices in the sidebar. Disconnect ends the current connection. Forget device also removes saved trust, pairing credentials, or network addresses; you will need to add the device again.", "Change language and appearance in Settings. Help in Settings and the macOS Help menu open the same guide."] },
        ],
      },
      bluetooth: {
        title: "Bluetooth connection", intro: "Have the device PIN ready, enable Bluetooth on your computer, and allow SmartLink to access it.",
        sections: [
          { title: "Pair and connect", steps: ["Choose Bluetooth in Add device, then Scan.", "Select the device and check its name or number. For initial pairing, enter the device PIN and a local alias.", "Select Trust this device if you want quick reconnection. The app securely saves the PIN.", "Choose Pair and connect and wait for authentication. The device then appears in the connected devices list."] },
          { title: "Reconnect", paragraphs: ["Choose a device under Trusted devices and connect. If asked to verify the PIN again, enter the device's current PIN.", "If another client is using the device, disconnect that client first. For discovery or connection failures, see the Bluetooth section in Connection troubleshooting."] },
        ],
      },
      wifi: {
        title: "Wi-Fi connection and setup", intro: "Your computer and device must be able to reach each other on the local network. Use a supported 2.4 GHz Wi-Fi network for setup.",
        sections: [
          { title: "Device already on the network", steps: ["Choose Wi-Fi in Add device and check Devices on the same network.", "Scan and select the device. Enter its PIN and a local alias when connecting for the first time.", "Wait for the connection, then open the device from the connected devices list."] },
          { title: "Set up a new device", steps: ["Connect your computer to the target Wi-Fi and check the current network shown in the app.", "Choose an available BLE or Hotspot setup method. BLE requires computer Bluetooth; Hotspot requires the device to be in hotspot mode.", "Scan and select the device, then enter its PIN. Allow access to saved Wi-Fi credentials if the system requests it.", "Wait for the device to join the target network. With hotspot setup, the computer must also return to its original network before the app connects to the device."] },
          { title: "Setup has not finished", paragraphs: ["Unavailable setup methods show a reason. Follow the message to check network interfaces, permissions, or the network band.", "If multiple unnumbered devices advertise identical hotspots, leave only the target device in hotspot mode and scan again.", "When waiting for the computer to restore its network, check that it has returned to the target Wi-Fi. The device hotspot is not the final local network."] },
        ],
      },
      serial: {
        title: "Read history over serial", intro: "Serial connections read and export infusion and syringe pump history. A successful connection opens the history workspace directly.",
        sections: [
          { title: "Connect", steps: ["Connect the device to the computer using a cable or adapter suitable for the device interface.", "Choose Serial in Add device, open the port list, and select the correct port.", "Choose Infusion pump or Syringe pump, enter the device connection password, and select Connect.", "Wait for device type and password verification, then view history or choose Export."] },
          { title: "No port or a connection timeout", paragraphs: ["Reconnect the cable and open the port list again to refresh it. If no port appears, check that the operating system detects the adapter and that any required driver is installed.", "Close other serial software using the port, check the port, device type, and connection password, then retry.", "The serial workspace does not show live monitoring or battery data. Their absence does not mean the connection failed."] },
        ],
      },
      monitor: {
        title: "Live data and alarms", intro: "After a wireless connection, the device workspace shows monitoring, device information, and logs supported by that model.",
        sections: [
          { title: "View device status", steps: ["Select a device in the sidebar and confirm the name and model in the workspace heading.", "Open Monitor for operating status and live readings, or Device for device information.", "Switch devices in the sidebar. Each device has its own data and history."] },
          { title: "What -- means", paragraphs: ["The -- placeholder means a value is unknown, has not arrived, or has not been reported as valid. It does not mean zero. Wait for device updates and check the connection status.", "If the connection drops or the live stream is unavailable, restore the connection and confirm that readings update again. Serial connections provide history only."] },
          { title: "Live alarms and historical logs", paragraphs: ["Live alarms show faults and warnings received during this connection. Read events stored on the device in Logs. These views cover different periods.", "Clearing an on-screen alarm record or dismissing a notice does not resolve the device fault or erase its historical logs."] },
        ],
      },
      history: {
        title: "History and export", intro: "Read device history and save it as CSV, TXT, or Excel (XLSX).",
        sections: [
          { title: "Read and filter", steps: ["For wireless devices, open Logs in the device workspace. Serial connections open history directly.", "Refresh to read records. Where filters are available, use keywords, dates, severity, or other conditions, then page through the results.", "If nothing matches, clear the filters and retry. Syringe pump history does not offer filters."] },
          { title: "Export a file", steps: ["Choose Export, select CSV, TXT, or XLSX, then choose a save location.", "Pages with filters export the complete device history matching those conditions, not just the current page. Pages without filters export all logs for that device.", "Keep the device connected until Export complete appears. You can minimize the progress panel and click it to expand it again."] },
          { title: "Pauses, interruptions, and failures", paragraphs: ["Choose Pause to stop after the current record block, then Resume when ready. If disconnected, reconnect the same device and resume manually.", "If device history changes during export, start a new export. For file write failures, check folder permissions and free disk space.", "Application logs in Settings contain app diagnostics, separate from device history. Deleting the app cache does not delete history stored on the device."] },
        ],
      },
      troubleshooting: {
        title: "Connection troubleshooting", intro: "Note the exact error message first, then check the relevant connection method.",
        sections: [
          { title: "Bluetooth: device missing or connection failed", steps: ["Check that the device is on, supports Bluetooth connections, and is within range.", "Enable computer Bluetooth and allow SmartLink access in system settings, then scan again.", "If the device is busy, disconnect other clients before retrying."] },
          { title: "Authentication: incorrect PIN or password", paragraphs: ["Check the target device's current PIN or connection password and enter it again. The device PIN and Wi-Fi password serve different purposes.", "If too many PIN attempts are reported, wait 30 seconds before retrying. Pair again when a trusted device requests verification."] },
          { title: "Wi-Fi: device missing or unreachable", steps: ["Check that the computer and device are on the same local network and the device has an IP address.", "Check whether a guest network, client isolation, or a firewall blocks discovery and connection. Contact your network administrator if changes are needed.", "If the connection service is not ready, wait for the device to finish joining the network and scan again. If it is busy, disconnect other clients."] },
          { title: "Wi-Fi: setup failed", paragraphs: ["Network missing or unsupported band: confirm that 2.4 GHz is enabled and the network name is not hidden.", "Authentication or security error: check Wi-Fi credentials and the WPA2-PSK/AES or compatibility settings indicated by the error.", "No IP address: check router DHCP and connected-device limits. If the computer's network or credentials cannot be read, grant the permissions requested by the system."] },
          { title: "Serial: no port, type mismatch, or timeout", steps: ["Check that the system detects the cable and adapter, then reopen the port list to refresh it.", "Verify the port, infusion or syringe pump selection, and device connection password.", "Close other programs using the port, then reconnect."] },
          { title: "Disconnected, missing data, or history read failure", paragraphs: ["Check that the device is online. Restore Bluetooth range, the network, or the cable connection, then reconnect. For persistent -- readings, check whether the device supports and reports that value.", "After a history read failure, restore the connection and refresh Logs. To resume an interrupted export, reconnect the same device and resume manually. Restart the export if history has changed.", "If the problem persists, open Contact support and prepare the error text, time, and device information."] },
        ],
      },
      support: {
        title: "Contact support", intro: "Contact TSYD using the details below. You can copy the phone number, email, or website address.",
        sections: [
          { title: "What to include", paragraphs: ["Include the app version, computer OS version, device model and firmware version, and connection method. Find the app version in Settings and wireless device information in its workspace.", "Describe the steps, time of occurrence, and exact error. Include an error screenshot if needed. Do not include device PINs, connection passwords, or Wi-Fi passwords."] },
          { title: "When diagnostic logs are needed", steps: ["In the Application logs section of Settings, choose Open Folder.", "If support needs more detail, enable Detailed diagnostics as instructed, reproduce the issue, then disable it. It also turns off automatically after 15 minutes.", "Review the files and provide relevant logs through the channel agreed with support. This help window does not send any information automatically."] },
        ],
      },
    },
  },
};
